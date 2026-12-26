"""把各部分装在一起。"""
import asyncio
import contextlib
import json
import logging
import os
import signal
import time

from aiohttp import web

from . import access, ai, config, desk, sync, util
from .ai.admin import Admin
from .ai.chatgpt import ChatGPT
from .chat import Chat
from .context import Ask, text
from .db import Store, backup, dump, public
from .net import Dead, Flaky, Net
from .push import Push
from .reader import Reader, film, office
from .relay import Relay
from .tail import Tail
from .util import Oops, now
from .vault import Vault
from .voice import Voice
from .webfiles import Web

log = logging.getLogger("hub")
AGAIN = 75          # 用这个退出码表示「请再把我拉起来」


class App:
    def __init__(self):
        config.ensure()
        self.store = Store(config.DATA / "qushui.db")
        self.vault = Vault(config.DATA / "secrets.bin")
        self.net, self.memo, self.tasks = Net(), {}, set()
        self.undo_keep, self.port, self.code = config.UNDO_KEEP, config.PORT, 0
        self.access, self.sync = access.Access(self), sync.Sync(self)
        self.chat, self.relay, self.reader, self.voice = Chat(self), Relay(self), Reader(self), Voice(self)
        self.web, self.tail, self.push, self.chatgpt = Web(self), Tail(self), Push(self), ChatGPT(self)
        self.admin = Admin(self)
        self.lan = desk.Lan(self, self.routes)
        self.cfg = {"awake": 0, "lan": 0, **json.loads(self.store.meta("cfg", "{}"))}
        self.over = asyncio.Event()
        self.ops = {**self.admin.ops(), "link": self.reader.link, "link.look": self.reader.look, "set": self.set, "pair": self.pair, "device.del": self.unpair,
                    "push.on": self.push.on, "push.off": self.push.off, "push.test": self.push_test,
                    "tail.look": lambda a, r: self.tail.look(), "tail.on": self.tail.on, "tail.off": self.tail.off,
                    "voice.get": self.voice.fetch, "film.update": self.film_update, "open": self.open, "update": self.update}

    # ---- 杂务
    def spawn(self, coro, quiet=False):
        t = asyncio.create_task(coro)
        self.tasks.add(t)

        def end(t):
            self.tasks.discard(t)
            if not t.cancelled() and t.exception() and not quiet:
                log.error("后台任务出错", exc_info=t.exception())
        t.add_done_callback(end)
        return t

    def sys(self):
        return {"name": config.HOST_NAME, "v": config.VERSION, "port": self.port, "voice": self.voice.state(), "lan": self.lan.state(), "tail": self.tail.state(),
                "auto": 1 if desk.autostart() else 0, "exe": 1 if desk.EXE.exists() else 0, "awake": self.cfg["awake"], "push": self.push.public,
                "office": 1 if office.has("word") and office.has("ppt") else 0, "film": desk.film_version(), "broken": 1 if self.vault.broken else 0}

    def tell_sys(self):
        self.sync.tell({"t": "sys", "sys": self.sys()})

    def device_key(self, c):
        """局域网设备装到主屏幕时要带的钥匙。"""
        return (self.store.devices().get(c.dev) or {}).get("key") if c.who[0] == "lan" else None

    def touch_ai(self, id):
        a = self.store.get("ais", id)
        if a and not a.get("gone"):
            self.admin.save(a)

    def login_done(self, id, ok, say=None):
        self.touch_ai(id)
        self.sync.tell({"t": "login", "ai": id, "ok": 1 if ok else 0, "say": say})

    # ---- 一轮说完
    def after_round(self, job, landed):
        c = self.store.get("convs", job.conv)
        if not c or c.get("gone") or not landed:
            return
        rows = [m for i in landed if (m := self.store.get("msgs", i)) and not m.get("gone")]
        if not rows:
            return
        names = [self.store.get("ais", m["by"])["name"] for m in rows]
        body = util.plain(rows[0]["text"], 160)
        if len(rows) > 1:
            body = f"{'、'.join(names)} 都说完了。{names[0]}：{body}"
        elif c["kind"] == "group":
            body = f"{names[0]}：{body}"
        self.sync.tell({"t": "done", "conv": c["id"], "title": c["name"], "text": body, "msg": rows[0]["id"], "mute": c.get("mute") or 0})
        if not c.get("mute") and not self.sync.watching(c["id"]):
            n = self.store.db.execute("SELECT COUNT(*) FROM convs WHERE gone=0 AND json_extract(body,'$.unread')>0").fetchone()[0]
            self.spawn(self.push.send(c["name"], body, c["id"], n))
        if c["kind"] == "group" and c.get("auto") == 1 and not job.redo:
            self.spawn(self.entitle(c["id"], job.round, rows), quiet=True)

    async def entitle(self, conv, round, rows):
        """新群聊聊过一轮后，按话题起个短名字。没起成就还叫成员的名字。"""
        me = self.store.get("msgs", round)
        for a in sorted((a for m in rows if (a := self.store.get("ais", m["by"]))), key=lambda a: a["kind"] != "gemini"):
            if not ai.usable(self, a):
                continue
            ask = Ask("你给聊天起标题。只输出标题本身：不超过 10 个字，具体、朴素，不加引号和标点，不用“讨论”“聊天”这类空话。用提问人的语言。")
            ask.add("user", [text(f"提问：{(me or {}).get('text', '')[:1200] or '（发来了文件）'}\n\n回答：{util.plain(rows[0]['text'], 600)}")])
            try:
                t = (await asyncio.wait_for(ai.provider(self, {**a, "think": "quick"}).reply(ask), 40)).text
            except Exception:
                return
            t = t.strip().splitlines()[0].strip(" \"'“”《》「」。.#*：:") if t.strip() else ""
            c = self.store.get("convs", conv)
            if t and len(t) <= 24 and c and c.get("auto") == 1:
                with self.store.tx():
                    self.store.put("convs", {**c, "name": t, "auto": 2})
            return

    # ---- 设置
    async def set(self, a, req):
        if "auto" in a:
            self.only_local(req)
            desk.set_autostart(bool(a["auto"]))
        if "awake" in a:
            self.cfg["awake"] = 1 if a["awake"] else 0
            desk.awake(self.cfg["awake"])
        if "lan" in a:
            self.only_local(req)
            self.cfg["lan"] = 1 if a["lan"] else 0
            await (self.lan.on() if a["lan"] else self.lan.off())
        self.store.set_meta("cfg", json.dumps(self.cfg))
        self.tell_sys()
        return {"sys": self.sys()}

    @staticmethod
    def only_local(req):
        if req["who"][0] != "local":
            raise Oops("这一项要在主机上改", "local", 403)

    def pair(self, a, req):
        """给手机扫的码。"""
        self.only_local(req)
        if a.get("way") == "tail":
            if not self.tail.url:
                raise Oops("还没有接上")
            return {"url": self.tail.url, "qr": desk.qr(self.tail.url)}
        s = self.lan.state()
        if not s["url"]:
            raise Oops("没有找到这台电脑在家里网络上的地址")
        long, short = self.access.new_code()
        return {"url": s["url"], "more": s["more"], "code": short, "qr": desk.qr(f"{s['url']}/?k={long}")}

    def unpair(self, a, req):
        self.only_local(req)
        self.store.drop_device(a["dev"])
        for c in list(self.sync.clients):
            if c.who == ("lan", a["dev"]):
                self.spawn(c.ws.close(code=1008), quiet=True)
        self.tell_sys()
        return {}

    async def push_test(self, a, req):
        return {"n": await self.push.send("曲水", "提醒已经打开，说完了会告诉你", a.get("conv") or "")}

    async def film_update(self, a, req):
        try:
            r = await desk.update_film(self)
        except Flaky:
            raise Oops("没有连上 PyPI")
        return {**r, "again": 0 if r.get("same") else 1}

    def open(self, a, req):
        self.only_local(req)
        what = a.get("what")
        if what == "data":
            desk.show_folder(config.DATA)
        elif what in ("https://tailscale.com/download", "https://chatgpt.com/settings/usage", "https://platform.openai.com/api-keys", "https://aistudio.google.com/apikey", "https://platform.deepseek.com/api_keys") or what == self.tail.need and what:
            desk.open_url(what)
        elif what == "file":
            f = self.store.get("files", a["file"])
            desk.show_folder(self.reader.dir(f))
        return {}

    async def update(self, a, req):
        """用拖进来的更新包换上新版。"""
        self.only_local(req)
        f = self.store.get("files", a["file"])
        if not f:
            raise Oops("没有找到更新包")
        v = await asyncio.to_thread(desk.install_package, self.reader.source(f))
        with self.store.tx():
            self.store.put("files", {**f, "gone": 1})
        self.reader.discard(f)
        asyncio.get_running_loop().call_later(.6, self.stop, AGAIN)
        return {"v": v}

    # ---- 路由
    def routes(self, lan=False):
        a = web.Application(middlewares=[access.guard], client_max_size=8 << 20)
        a["hub"], a["lan"] = self, lan
        g, p = a.router.add_get, a.router.add_post
        g("/", self.web.index)
        g("/a/{v}/{path:.+}", self.web.asset)
        g("/sw.js", self.web.sw)
        g("/manifest.webmanifest", self.web.manifest)
        for n in ("/favicon.ico", "/apple-touch-icon.png", "/icon.png"):
            g(n, self.web.icon)
        g("/api/ping", self.ping)
        g("/api/ws", self.sync.ws)
        g("/api/voice", self.voice.ws)
        g("/api/history", sync.history)
        g("/api/search", sync.search)
        p("/api/do", self.chat.do)
        g("/api/up/{id}", self.reader.upload)
        a.router.add_put("/api/up/{id}", self.reader.upload)
        g("/f/{id}/{what}", self.reader.serve)
        if lan:
            g("/pair", self.pair_page)
            g("/pair.js", self.pair_page)
            p("/api/pair", self.pair_in)
        else:
            g("/auth/callback", self.chatgpt.callback)
            p("/api/host/{what}", self.host)
        return a

    async def ping(self, req):
        return web.json_response({"app": "qushui", "v": self.web.version, "pid": os.getpid(), "data": str(config.DATA)})

    async def host(self, req):
        self.only_local(req)
        code = {"quit": 0, "restart": AGAIN}.get(req.match_info["what"])
        if code is None:
            raise web.HTTPNotFound()
        asyncio.get_running_loop().call_later(.2, self.stop, code)
        return web.json_response({"ok": 1})

    async def pair_page(self, req):
        if req.path == "/pair.js":
            return self.web._send(req, self.web.files["pair.js"][0], "text/javascript", {"Cache-Control": "no-store"})
        if req["who"]:
            return web.HTTPFound("/")
        return self.web._send(req, self.web.files["pair.html"][0].replace(b"{{v}}", self.web.version.encode()), "text/html", {"Cache-Control": "no-store", "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'"})

    async def pair_in(self, req):
        code = str((await req.json()).get("code") or "")
        id, tok, key = self.access.pair("".join(c for c in code if c.isdigit()), access.device_name(req.headers.get("User-Agent", "")))
        resp = web.json_response({"ok": 1})
        self.access.set_cookie(resp, tok)
        self.tell_sys()
        return resp

    # ---- 起停
    def stop(self, code=0):
        self.code = code
        self.over.set()

    async def chores(self):
        """定时的零碎：清理、备份、看看 Tailscale。"""
        n = 0
        while True:
            try:
                self.chat.sweep()
                self.voice.rest()
                await self.reader.clear()
                if n % 12 == 0:
                    self.store.tidy()
                    self.reader.tidy()
                    await self.backup()
                await self.tail.look()
            except Exception:
                log.exception("例行整理出错")
            n += 1
            await asyncio.sleep(300)

    async def backup(self):
        """每天一份，留七份。"""
        d = config.DATA / "backups"
        d.mkdir(exist_ok=True)
        out = d / time.strftime("qushui-%Y%m%d.db")
        if not out.exists():
            part = out.with_suffix(".part")
            part.unlink(missing_ok=True)
            await asyncio.to_thread(backup, self.store.path, part)
            part.replace(out)
            for p in sorted(d.glob("qushui-*.db"))[:-7]:
                p.unlink(missing_ok=True)

    @staticmethod
    def last_port():
        """上次用的端口优先，别的设备记着的地址才不会变。"""
        try:
            p = int((config.DATA / "port").read_text("utf-8"))
        except (OSError, ValueError):
            p = 0
        return p if 1024 < p < 65536 and "QUSHUI_PORT" not in os.environ else config.PORT

    async def run(self):
        runner = web.AppRunner(self.routes(), access_log=None, shutdown_timeout=2)
        await runner.setup()
        for port in dict.fromkeys([self.last_port(), *range(config.PORT, config.PORT + 20)]):
            try:
                await web.TCPSite(runner, "127.0.0.1", port).start()
                self.port = port
                break
            except OSError:
                st, _, o = 0, None, {}
                try:
                    st, _, o = await self.net.json("GET", f"http://127.0.0.1:{port}/api/ping", timeout=3)
                except Flaky:
                    pass
                if st == 200 and o.get("app") == "qushui" and o.get("data") == str(config.DATA):
                    log.info("已经有一个在运行了")
                    await self.net.close()
                    return 3
        else:
            raise RuntimeError("找不到能用的端口")
        (config.DATA / "port").write_text(str(self.port), "utf-8")
        self.chat.seed()
        self.admin.refresh()
        desk.awake(self.cfg["awake"])
        if self.cfg["lan"]:
            try:
                await self.lan.on()
            except (OSError, Oops):
                log.exception("局域网入口没有打开")
        self.relay.resume()
        self.spawn(self.web.watch())
        self.spawn(self.chores())
        self.spawn(self.voice.early())
        self.spawn(self.reader.early(), quiet=True)
        for s in (signal.SIGINT, signal.SIGTERM):
            signal.signal(s, lambda *_: asyncio.get_event_loop().call_soon_threadsafe(self.stop, 0))
        log.info("曲水 %s 在 http://127.0.0.1:%d", self.web.version, self.port)
        try:
            await self.over.wait()
        finally:
            await self.relay.close()
            await self.sync.close()
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(3), self.chatgpt.lock:           # 正换着令牌就等它收好
                    pass
            film.halt()
            for t in list(self.tasks):
                t.cancel()
            await asyncio.gather(*self.tasks, return_exceptions=True)
            await self.lan.off()
            await runner.cleanup()
            await self.net.close()
            self.voice.pool.shutdown(wait=False, cancel_futures=True)
            self.store.close()
        return self.code
