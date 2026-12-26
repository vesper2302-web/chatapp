"""谁能进来、订阅登录、提醒、手机连接、更新。"""
import asyncio
import base64
import json
import os
import pathlib
import shutil
import sys
import tempfile
import time
import zipfile

import aiohttp
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from kit import ROOT, Check, Dev, Rig, free
sys.path.insert(0, str(ROOT))

ok = Check()
u64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
FAKE = r'''
import json, pathlib, sys
p = pathlib.Path(__file__).with_suffix(".json")
d = json.loads(p.read_text()) if p.exists() else {"serve": {}, "ask": 1}
a = sys.argv[1:]
if a[:2] == ["status", "--json"] and d.get("mute"):
    print("failed to connect to local tailscaled")
elif a[:2] == ["status", "--json"] and d.get("late"):
    print(json.dumps({"BackendState": "Starting"}))
elif a[:2] == ["status", "--json"]:
    print(json.dumps({"BackendState": "Running", "Self": {"DNSName": "Study.tail1234.ts.net.", "UserID": 7}, "User": {"7": {"LoginName": "me@example.com"}}}))
elif a[:3] == ["serve", "status", "--json"]:
    print(json.dumps({"TCP": {k: {"HTTPS": True} for k in d["serve"]}, "Web": {"study.tail1234.ts.net:" + k: {"Handlers": {"/": {"Proxy": v}}} for k, v in d["serve"].items()}} if d["serve"] else {}))
elif a[0] == "serve" and a[-1] == "off":
    d["serve"].pop(a[1].split("=")[1]); p.write_text(json.dumps(d))
elif a[0] == "serve":
    if d.pop("ask", None):
        p.write_text(json.dumps(d)); print("\nServe is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=abc\n", flush=True)
        import time; time.sleep(30)
    d["serve"][a[2].split("=")[1]] = a[3]; p.write_text(json.dumps(d)); print("Serve started and running in the background.")
'''


async def main():
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="qs-door-", dir=os.environ.get("QUSHUI_TMP")))
    # 装成真的安装目录的样子，好测更新
    app = tmp / "app"
    for d in ("hub", "web"):
        shutil.copytree(ROOT / d, app / d, ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copy(ROOT / "version.json", app)
    (tmp / "ts.py").write_text(FAKE)
    (tmp / "data").mkdir()
    import kit
    kit.ROOT = app
    rig = await Rig(data=tmp / "data", QUSHUI_TAILSCALE=str(tmp / "ts.py")).start()
    try:
        await doors(rig)
        await login(rig)
        await push(rig)
        await tail(rig, tmp)
        await update(rig, tmp)
    except Exception:
        print((rig.data / "logs" / "hub.log").read_text("utf-8")[-3000:])
        raise
    finally:
        await rig.stop()
        shutil.rmtree(tmp, ignore_errors=True)


async def code(rig, path="/api/history?conv=x", base=None, method="GET", **head):
    async with rig.s.request(method, (base or rig.base) + path, headers=head, allow_redirects=False, **({"json": {"op": "stop", "conv": "x"}} if method == "POST" else {})) as r:
        return r.status


async def doors(rig):
    port = rig.port
    ok(await code(rig) == 200, "本机能进")
    ok(await code(rig, Host="evil.example.com") == 403, "换个域名指过来，不让进")
    ok(await code(rig, Origin="https://evil.example.com") == 403 and await code(rig, "/api/do", method="POST", Origin="https://evil.example.com") == 403, "别的网页不能借道")
    ok(await code(rig, **{"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image"}) == 403, "别的网页不能嵌图试探")
    ok(await code(rig, Origin=f"http://127.0.0.1:{port}") == 200, "自己的页面正常")
    ok(await code(rig, **{"X-Forwarded-For": "1.2.3.4"}) == 403, "被转发进来又没有身份的，不让进")
    async with rig.s.get(rig.base + "/") as r:
        csp = r.headers["Content-Security-Policy"]
        ok("script-src 'self'" in csp and "frame-ancestors 'none'" in csp, "网页有严格的内容策略")
    async with rig.s.get(rig.base + "/f/../../qushui.db/raw") as r:
        ok(r.status in (403, 404), "取不到媒体以外的文件", r.status)
    # 二维码和六位数是一对
    from hub.access import Access
    from hub.util import Oops
    x = Access(type("A", (), {"store": type("S", (), {"put_device": staticmethod(lambda *a: None)})})())

    def used(code):
        try:
            return not x.pair(code)
        except Oops:
            return True
    (l1, s1), (l2, s2) = x.new_code(), x.new_code()
    ok(used(s1) and used(l1) and not used(l2) and used(s2), "换一个码，旧的作废；扫过二维码，六位数也作废")
    # 局域网：默认关着
    a = await Dev(rig).on()
    lan = f"http://127.0.0.1:{rig.lan_port}"
    try:
        await code(rig, base=lan)
        ok(False, "局域网入口默认关着")
    except aiohttp.ClientError:
        ok(True, "局域网入口默认关着")
    await rig.do("set", lan=1)
    ok(await code(rig, base=lan) == 401 and await code(rig, "/", base=lan) == 302 and await code(rig, "/pair", base=lan) == 200 and await code(rig, "/pair.js", base=lan) == 200, "没配对只能看到配对页")
    p = await rig.do("pair", way="lan")
    ok(len(p["code"]) == 6 and p["qr"]["n"] >= 21, "有六位码和二维码", p["url"])
    async with aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as s:
        for _ in range(3):
            async with s.post(lan + "/api/pair", json={"code": "000000" if p["code"] != "000000" else "111111"}) as r:
                assert r.status == 403
        async with s.post(lan + "/api/pair", json={"code": p["code"]}, headers={"User-Agent": "iPhone"}) as r:
            ok(r.status == 200 and "HttpOnly" in r.headers["Set-Cookie"], "输对六位码就连上")
        async with s.get(lan + "/api/history?conv=x") as r:
            ok(r.status == 200, "连上后能用")
        async with s.post(lan + "/api/pair", json={"code": p["code"]}) as r:
            ok(r.status == 403, "配对码只能用一次")
        async with s.post(lan + "/api/do", json={"op": "ai.key", "ai": "gpt", "via": "key", "key": "sk-x"}) as r:
            ok(r.status == 403, "没加密的连接上不收密钥")
        async with s.post(lan + "/api/do", json={"op": "set", "auto": 1}) as r:
            ok(r.status == 403, "远端不能改这台电脑的设置")
        async with s.get(lan + "/manifest.webmanifest") as r:
            start = (await r.json(content_type=None))["start_url"]
        ok(start.startswith("/?k="), "装到主屏幕的图标带着钥匙")
        await a.until(lambda d: d.sys["lan"]["devs"], why="设备列表")
        ok(a.sys["lan"]["devs"][0]["name"] == "iPhone", "主机上看得到这台设备")
        async with aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as s2:
            async with s2.get(lan + start) as r:
                ok(r.status == 200 and str(r.url).endswith("/"), "从主屏幕打开能直接进")
        # 旧令牌随之作废，用扫码的长码再来一台
        await rig.do("device.del", dev=a.sys["lan"]["devs"][0]["id"])
        async with s.get(lan + "/api/history?conv=x") as r:
            ok(r.status == 401, "移除后就进不来了")
    await rig.do("set", lan=0)
    try:
        await code(rig, base=lan)
        ok(False, "关掉后入口消失")
    except aiohttp.ClientError:
        ok(True, "关掉后入口消失")
    await a.off()


async def login(rig):
    a = await Dev(rig).on()
    u = (await rig.do("ai.login", ai="gpt", quiet=1))["url"]
    async with rig.s.get(u) as r:
        t = await r.text()
        ok(r.status == 200 and "登录好了" in t, "用 ChatGPT 登录走通", t[-200:])
    await a.until(lambda d: any(o["t"] == "login" and o["ok"] for o in d.other), why="登录通知")
    ok(a.db["ais"]["gpt"]["ways"]["plan"].get("who") == "someone@example.com" and a.db["ais"]["gpt"]["ok"] == 1, "界面知道登录的是谁", a.db["ais"]["gpt"])
    c = await rig.do("ai.check", ai="gpt")
    ok(c.get("said") == "在的", "用订阅额度能说话", c)
    ok([m["id"] for m in a.db["ais"]["gpt"]["ways"]["plan"]["models"]] == ["gpt-6.3-astra", "gpt-6-luna"], "订阅可用的模型", a.db["ais"]["gpt"]["ways"]["plan"])
    # 令牌被对方作废：换一次再来，人无感
    n = len([x for x in await rig.log("token") if x["grant"] == "refresh_token"])
    await rig.ctl(who="gpt", fail=[{"status": 401, "body": {"detail": "Unauthorized"}}])
    r = await a.say("dm-gpt", "你好")
    ok(a.round(r)[0]["state"] == "ok" and len([x for x in await rig.log("token") if x["grant"] == "refresh_token"]) == n + 1, "令牌过期自动换新", a.round(r))
    await rig.ctl(who="gpt", fail=[{"status": 429, "body": {"error": {"code": "subscription_sharing_usage_limit_exceeded", "message": "limit"}}}])
    r = await a.say("dm-gpt", "你好")
    ok(a.round(r)[0]["err"]["code"] == "quota" and "订阅额度" in a.round(r)[0]["err"]["text"], "额度用完说清楚，不反复试", a.round(r))
    # 换令牌时被拒，比如换了网络：说清楚，登录还留着
    old = {"status": 401, "body": {"detail": "Unauthorized"}}
    await rig.ctl(who="auth", block=1)
    await rig.ctl(who="gpt", fail=[old])
    r = await a.say("dm-gpt", "你好")
    await rig.ctl(who="auth", block=0)
    ok(a.round(r)[0]["state"] == "skip" and "地区或网络" in a.round(r)[0]["err"]["text"] and a.db["ais"]["gpt"]["ok"] == 1, "换令牌被拒，登录不会丢", a.round(r))
    # 正换着令牌，有人按了停下，或者主机要退出：新的照样收好
    await rig.ctl(who="auth", slow=.8)
    await rig.ctl(who="gpt", fail=[old])
    r = await a.say("dm-gpt", "你好", wait=False)
    await asyncio.sleep(.4)
    await rig.do("stop", conv="dm-gpt")
    r = await a.say("dm-gpt", "你好")
    ok(a.round(r)[0]["state"] == "ok", "正换着令牌时停下，登录不会丢", a.round(r))
    await rig.ctl(who="gpt", fail=[old])
    r = await a.say("dm-gpt", "你好", wait=False)
    await asyncio.sleep(.4)
    async with rig.s.post(rig.base + "/api/host/quit") as q:
        assert q.status == 200
    ok(await asyncio.to_thread(rig.ph.wait, 10) == 0, "正换着令牌也能退出")
    await rig.ctl(who="auth", slow=0)
    rig.up_hub()
    await rig.ready()
    await a.on()
    await a.settle(r)
    ok(a.round(r)[0]["state"] == "ok", "正换着令牌时退出，登录不会丢", a.round(r))
    async with rig.s.get(f"{rig.base}/auth/callback?state=bogus&code=1") as r:
        ok(r.status == 400, "来历不明的回调不认")
    raw = (rig.data / "logs" / "hub.log").read_text("utf-8")
    ok("at1" not in raw and "rt1" not in raw and "someone@" not in raw, "日志里没有令牌和邮箱")
    await rig.do("ai.logout", ai="gpt")
    ok(any(x["ok"] for x in await rig.log("revoke")), "退出时通知对方作废")
    await a.until(lambda d: not d.db["ais"]["gpt"]["ok"], why="退出")
    u = (await rig.do("ai.login", ai="gpt", quiet=1))["url"]
    ok("client_id=oaiapp_123" in u and "agent_name_hint" not in u, "再登录沿用登记过的编号", u[:200])
    await rig.ctl(who="auth", deny=1)
    async with rig.s.get(u) as r:
        ok("没有登录" in await r.text(), "取消授权也有交代")
    await a.off()


async def push(rig):
    a = await Dev(rig).on()
    await rig.do("ai.key", ai="gpt", via="key", key="sk-test-openai")
    ua, auth = ec.generate_private_key(ec.SECP256R1()), os.urandom(16)
    here = ua.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    await rig.do("push.on", dev="phone", base="https://study.tail1234.ts.net", sub={"endpoint": rig.mock + "/push/abc", "keys": {"p256dh": u64(here), "auth": u64(auth)}})
    await a.say("dm-gpt", "成都三天")
    t = time.time()
    while not (got := await rig.log(push=True)) and time.time() - t < 5:
        await asyncio.sleep(.05)
    ok(len(got) == 1 and got[0]["head"]["Content-Encoding"] == "aes128gcm" and got[0]["head"]["Authorization"].startswith("vapid t="), "说完了推一条提醒", got)
    # 按规范解开，确认手机真能读
    b = base64.b64decode(got[0]["body"])
    salt, n = b[:16], b[20]
    peer, box = b[21:21 + n], b[21 + n:]
    kd = lambda s, k, i, n: HKDF(hashes.SHA256(), n, s, i).derive(k)
    ikm = kd(auth, ua.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), peer)), b"WebPush: info\0" + here + peer, 32)
    raw = AESGCM(kd(salt, ikm, b"Content-Encoding: aes128gcm\0", 16)).decrypt(kd(salt, ikm, b"Content-Encoding: nonce\0", 12), box, None)
    o = json.loads(raw.rstrip(b"\2"))
    ok(o["web_push"] == 8030 and o["notification"]["title"] == "GPT" and "三天够用" in o["notification"]["body"] and o["notification"]["navigate"] == "https://study.tail1234.ts.net/#dm-gpt", "解开后是标题、正文和要打开的聊天", o)
    who = json.loads(base64.urlsafe_b64decode(got[0]["head"]["Authorization"].split("t=")[1].split(",")[0].split(".")[1] + "=="))["sub"]
    ok(who.startswith("mailto:") and "localhost" not in who, "联系地址写成苹果肯收的样子", who)
    # 签名也核对
    import jwt_check
    ok(jwt_check.good(got[0]["head"]["Authorization"], a.sys["push"], rig.mock), "推送签名有效")
    await rig.ctl(reset=1)
    await a.ws.send_json({"t": "view", "conv": "dm-gpt", "on": True})
    await asyncio.sleep(.05)
    await a.say("dm-gpt", "成都三天")
    await asyncio.sleep(.2)
    ok(not await rig.log(push=True), "正看着的时候不打扰")
    await a.ws.send_json({"t": "view", "conv": None, "on": False})
    await rig.ctl(who="push", status=410)
    await a.say("dm-gpt", "成都三天")
    await asyncio.sleep(.2)
    await a.say("dm-gpt", "成都三天")
    await asyncio.sleep(.2)
    ok(len(await rig.log(push=True)) == 1, "设备不要了就不再发")
    await a.off()


async def tail(rig, tmp):
    a = await Dev(rig).on()
    st = await rig.do("tail.look")
    ok(st["run"] == "Running" and st["dns"] == "study.tail1234.ts.net" and not st["url"], "看得到 Tailscale 的状态", st)
    host = "study.tail1234.ts.net"
    ok(await code(rig, Host=host) == 403, "没有身份头不让进")
    ok(await code(rig, Host=host, **{"Tailscale-User-Login": "other@example.com"}) == 403, "别人的账号不让进")
    ok(await code(rig, Host=host, **{"Tailscale-User-Login": "me@example.com", "X-Forwarded-For": "100.1.1.1"}) == 200, "自己的设备能进")
    ok(await code(rig, **{"Tailscale-User-Login": "me@example.com"}) == 403, "伪造身份头直连也不行")
    st = await rig.do("tail.on")
    ok(st["need"] == "https://login.tailscale.com/f/serve?node=abc", "第一次要同意时给出链接", st)
    st = await rig.do("tail.on")
    ok(st["url"] == "https://study.tail1234.ts.net" and not st["need"], "一键接上", st)
    p = await rig.do("pair", way="tail")
    ok(p["url"] == st["url"] and p["qr"]["n"] > 20, "给出手机要扫的码")
    # 端口被别的程序占了，换一个，手机上的地址不变
    await a.off()
    rig.ph.terminate()
    rig.ph.wait()
    rig.port = free()
    rig.base, rig.env["QUSHUI_PORT"] = f"http://127.0.0.1:{rig.port}", str(rig.port)
    rig.up_hub()
    await rig.ready()
    st = await rig.do("tail.look")
    ok(st["url"] == "https://study.tail1234.ts.net", "主机换了端口，外面的地址不变", st)

    def fake(**k):
        p = tmp / "ts.json"
        p.write_text(json.dumps({**json.loads(p.read_text()), **k}))
    me = {"Tailscale-User-Login": "me@example.com"}
    fake(mute=1)
    st = await rig.do("tail.look")
    ok(st["url"] and await code(rig, Host=host, **me) == 200, "Tailscale 一时不答话，自己的设备照样能进", st)
    fake(mute=0, late=1)
    await rig.do("tail.look")
    ok(await code(rig, Host=host, **me) == 403, "它还没起来，先不认")
    fake(late=0)
    t = time.time()
    while await code(rig, Host=host, **me) != 200 and time.time() - t < 12:
        await asyncio.sleep(.3)
    ok(time.time() - t < 10, f"等它起来，设备一来就认得（{time.time() - t:.1f} 秒）")
    st = await rig.do("tail.off")
    ok(not st["url"], "一键断开")


async def update(rig, tmp):
    a = await Dev(rig).on()
    v0 = a.v
    # 网页一变，各端就知道
    (tmp / "app" / "web" / "index.html").write_text((tmp / "app" / "web" / "index.html").read_text("utf-8") + "<!-- 改了 -->", "utf-8")
    await a.until(lambda d: any(o["t"] == "new" and o["v"] != v0 for o in d.other), 8, "新版通知")
    ok(True, "网页换新，各端立刻知道")
    for n in ("app/../../evil.txt", "app//evil.txt", "app/C:/evil.txt"):
        bad = tmp / "坏.zip"
        with zipfile.ZipFile(bad, "w") as z:
            for k in ("hub/__main__.py", "web/index.html"):
                z.writestr("app/" + k, "x")
            z.writestr("app/version.json", '{"version":"9.9.8"}')
            z.writestr(n, "x")
        f = await rig.put(bad)
        st, o = await rig.do("update", ok=False, file=f["id"])
        ok(st == 400 and "奇怪的路径" in o["error"] and not (tmp.parent / "evil.txt").exists() and not (tmp / "app.new").exists(), f"有问题的更新包不装（{n}）", o)
    from hub.desk import _inside, look_package
    whole = tmp / "曲水-9.9.7-完整版.zip"
    with zipfile.ZipFile(whole, "w") as z:
        for n in ("Qushui.exe", "runtime/python.exe", "source/version.json", "source/hub/__main__.py", "app/hub/__main__.py", "app/web/index.html"):
            z.writestr("Qushui/" + n, "x")
        z.writestr("Qushui/app/version.json", '{"version":"9.9.7"}')
    with zipfile.ZipFile(whole) as z:
        ok(look_package(whole) == "9.9.7" and set(_inside(z)) == {"hub/__main__.py", "web/index.html", "version.json"}, "完整版压缩包也能拿来更新，只取程序那部分")
    good = tmp / "曲水-9.9.9.zip"
    with zipfile.ZipFile(good, "w") as z:
        for p in (tmp / "app").rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.name != "version.json":
                z.write(p, "app/" + p.relative_to(tmp / "app").as_posix())
        z.writestr("app/version.json", '{"version":"9.9.9"}')
    f = await rig.put(good)
    o = await rig.do("update", file=f["id"])
    rig.ph.wait(10)
    ok(o["v"] == "9.9.9" and rig.ph.returncode == 75 and json.loads((tmp / "app.new" / "version.json").read_text())["version"] == "9.9.9" and (tmp / "update.json").exists(), "更新包解好，主机请求重启", rig.ph.returncode)


asyncio.run(main())
ok.end()
