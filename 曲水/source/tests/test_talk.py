"""聊天、接力、断线、删除、同步。"""
import asyncio
import json
import sys

from kit import Check, Dev, Rig

ok = Check()


async def main():
    rig = await Rig(QUSHUI_UNDO="1").start()
    try:
        await run(rig)
    except Exception:
        print((rig.data / "logs" / "hub.log").read_text("utf-8")[-3000:])
        raise
    finally:
        await rig.stop()


async def run(rig):
    a = await Dev(rig).on()
    ok(len(a.db["ais"]) == 3 and len(a.db["convs"]) == 4, "首次启动有三位 AI、三个私聊、一个群聊", a.db["convs"])
    g = a.conv()["id"]
    ok(not any(x["ok"] for x in a.db["ais"].values()), "没填密钥时都标为未接入")

    # 没接入时发话：一行安静的说明，不卡住
    r = await a.say(g, "你们好")
    rows = a.round(r)
    ok([m["state"] for m in rows] == ["skip"] and rows[0]["err"]["code"] == "none", "一位都没接入时，只有一行安静的说明", rows)

    # 接入
    st, o = await rig.do("ai.key", ok=False, ai="gpt", via="plan", key="x")
    ok(st == 400, "订阅方式不收密钥")
    o = await rig.do("ai.join", ai="gpt", via="key", key="sk-wrong")
    ok(o.get("code") == "key" and o.get("bad") and not a.db["ais"]["gpt"]["ok"] and not a.db["ais"]["gpt"]["ways"].get("key", {}).get("has"), "密钥不对就不留下", o)
    await rig.do("ai.key", ai="gem", via="key", key="wrong")
    c = await rig.do("ai.check", ai="gem")
    ok(c.get("code") == "key", "密钥不对能认出来", c)
    res = await rig.keys()
    ok(all(x.get("said") == "在的" for x in res), "三家都接上了", res)
    ok(a.db["ais"]["gpt"]["ways"]["key"].get("has") == 1 and "sk-test" not in json.dumps(a.db, ensure_ascii=False), "界面只知道填过，拿不到密钥")
    raw = (rig.data / "secrets.bin").read_bytes()
    ok(b"sk-test" not in raw, "密钥在磁盘上是加密的")
    ms = {k: [m["id"] for m in v["ways"][v["via"]]["models"]] for k, v in a.db["ais"].items()}
    ok(ms["gpt"] == ["gpt-6.3-astra", "gpt-6-luna"] and ms["gem"][0] == "gemini-4-carbon" and len(ms["gem"]) == 3 and ms["ds"][0] == "deepseek-flash", "模型列表去掉了无关的", ms)

    # 群聊接力
    await rig.ctl(reset=1)
    r = await a.say(g, "下个月去成都三天，怎么安排？")
    rows = a.round(r)
    ok([m["by"] for m in rows] == ["gpt", "gem", "ds"] and all(m["state"] == "ok" for m in rows), "三位按次序说完", rows)
    ok(not any(m["state"] == "skip" for m in a.msgs(g)), "上一轮的说明行已经收走")
    log = await rig.log()
    gem, ds = next(x for x in log if x["who"] == "gem"), next(x for x in log if x["who"] == "ds")
    ok(any("〔GPT〕" in str(s) and "三天够用" in str(s) for s in gem["seen"]), "Gemini 看到了 GPT 的话", gem["seen"])
    ok(any("〔Gemini〕" in str(s) for s in ds["seen"]) and any("〔GPT〕" in str(s) for s in ds["seen"]), "DeepSeek 看到了前两位")
    ok("在座的还有 GPT、Gemini" in ds["system"], "知道在座有谁", ds["system"][:200])
    await a.until(lambda d: d.db["convs"][g]["name"] == "成都三天怎么玩", why="自动起名")
    ok(1, "聊过一轮后自动起名")
    ok(a.db["convs"][g]["last"]["by"] == "ds" and "两位说得差不多" in a.db["convs"][g]["last"]["text"], "列表摘要是最后一句")

    # 第二轮：自己说过的是 assistant
    await rig.ctl(reset=1)
    await a.say(g, "预算再压一压呢", order=["ds"])
    ds = (await rig.log("ds"))[0]
    ok(any(s[0] == "assistant" and "两位说得差不多了" in s[1] for s in ds["seen"]), "自己说过的话算自己的", [s[0] for s in ds["seen"]])
    ok(a.db["convs"][g]["seats"] == ["ds"], "席位跟着这次的选择")
    r = await a.say(g, "记一笔：先不订票", order=[])
    ok(a.round(r) == [] and not a.db["convs"][g].get("job"), "一位都不点就只是记下来")

    # 波动：503 两次、断在一半，自动接上
    await rig.ctl(reset=1)
    await rig.ctl(who="gpt", fail=[503, "cut"])
    seen = []
    a.bell.clear()
    r = await a.say(g, "换个说法再问一次成都", order=["gpt", "gem"], wait=False)
    async def spy():
        while True:
            for m in a.round(r):
                if m.get("label") and m["label"] not in seen:
                    seen.append(m["label"])
            await asyncio.sleep(.005)
    t = asyncio.create_task(spy())
    await a.settle(r)
    t.cancel()
    rows = a.round(r)
    ok(len(rows) == 2 and rows[0]["state"] == "ok" and rows[0]["text"].startswith("三天够用") and "正在重连" in "".join(seen), "断两次后自动接上，不留半截", (seen, rows))
    # 一直失败：跳过它，下一位照常
    await rig.ctl(who="gpt", fail=[500] * 9)
    r = await a.say(g, "再来一次成都", order=["gpt", "gem"])
    rows = a.round(r)
    ok([m["state"] for m in rows] == ["skip", "ok"] and rows[0]["err"]["text"] == "这次没接上，先跳过了。", "一直失败就跳过，后面照常", rows)
    await rig.ctl(who="gpt", fail=[])
    await rig.do("redo", msg=rows[0]["id"])
    await a.until(lambda d: d.db["msgs"][rows[0]["id"]]["state"] == "ok", why="重试")
    ok(1, "点再试一次能补上")
    # 想了很久才断线：不算在重连的时间里，照样再试
    await rig.ctl(who="gpt", delay=1.3, fail=["cut"])
    r = await a.say(g, "慢慢想，成都", order=["gpt", "gem"])
    ok([m["state"] for m in a.round(r)] == ["ok", "ok"], "想了很久才断线，也会再试一次", a.round(r))
    await rig.ctl(who="gpt", delay=0)
    # 余额不足
    await rig.ctl(who="ds", fail=[402])
    r = await a.say(g, "成都呢", order=["ds"])
    ok(a.round(r)[0]["err"]["code"] == "quota", "余额不足直接说明，不反复试", a.round(r))
    await rig.do("send", conv=g, msg="mnext0001", text="算了", order=[])

    # 重新回答失败时，原来的还在
    await rig.ctl(reset=1)
    r = await a.say(g, "写个去重的代码", order=["gpt"])
    m = a.round(r)[0]
    await rig.ctl(who="gpt", fail=[500] * 9)
    await rig.do("redo", msg=m["id"])
    await a.until(lambda d: any(o["t"] == "say" for o in d.other), why="提示")
    ok(a.db["msgs"][m["id"]]["state"] == "ok" and a.db["msgs"][m["id"]]["text"] == m["text"], "重来没成功，原回答还在")
    await rig.ctl(who="gpt", fail=[])

    # 插话：取消没说完的，新一轮能看到新的话
    await rig.ctl(reset=1)
    await rig.ctl(who="gem", delay=.6)
    r1 = await a.say(g, "成都三天", order=["gpt", "gem", "ds"], wait=False)
    await a.until(lambda d: [m["state"] for m in d.round(r1)] == ["ok", "wait"], why="轮到 Gemini")
    r2 = await a.say(g, "对了，带着老人", order=["gem", "ds"])
    ok([m["by"] for m in a.round(r1)] == ["gpt"] and [m["by"] for m in a.round(r2)] == ["gem", "ds"], "插话后没说的人听到新的话", (a.round(r1), a.round(r2)))
    gem = (await rig.log("gem"))[-1]
    ok(any("带着老人" in str(s) for s in gem["seen"]) and any("三天够用" in str(s) for s in gem["seen"]), "新一轮带着前面的内容")
    # 停下
    r = await a.say(g, "成都三天", order=["gem", "ds"], wait=False)
    await a.until(lambda d: d.round(r), why="占位")
    await rig.do("stop", conv=g)
    await a.settle(r)
    ok(a.round(r) == [], "停下后不留占位")
    await rig.ctl(who="gem", delay=0)

    # 删除、撤回、反悔，AI 之后看不到
    r = await a.say(g, "成都，暗号是青椒", order=["gpt"])
    m = a.round(r)[0]
    u = await rig.do("del", msgs=[m["id"]])
    await a.until(lambda d: not d.round(r), why="删除")
    ok(u["undo"] == [m["id"]], "删掉 AI 的一条")
    await rig.do("undel", msgs=u["undo"])
    await a.until(lambda d: d.round(r), why="恢复")
    ok(a.round(r)[0]["text"] == m["text"], "反悔能恢复")
    u = await rig.do("recall", msg=r)
    ok(u["text"] == "成都，暗号是青椒" and len(u["undo"]) == 2, "撤回把原话还给输入框", u)
    import sqlite3
    db = sqlite3.connect(rig.data / "qushui.db")
    ok(not db.execute("SELECT 1 FROM ops WHERE res LIKE '%青椒%'").fetchone(), "撤回的话不另外留底")
    db.close()
    await rig.ctl(reset=1)
    await a.say(g, "刚才的暗号是什么？", order=["gpt"])
    gpt = (await rig.log("gpt"))[0]
    ok(not any("青椒" in str(s) for s in gpt["seen"]), "撤回后 AI 也看不到了")

    # 引用
    await rig.ctl(reset=1)
    await a.say(g, "这句展开讲讲", order=["ds"], quote={"by": "gpt", "text": "熊猫基地要早"})
    ds = (await rig.log("ds"))[0]
    ok(any("（引用GPT说过的：“熊猫基地要早”）" in str(s) for s in ds["seen"]), "引用带给了 AI", ds["seen"][-2:])

    # 新话题：之前的不再带
    await rig.do("topic", conv=g)
    await rig.ctl(reset=1)
    await a.say(g, "成都有什么好吃的", order=["gpt"])
    gpt = (await rig.log("gpt"))[0]
    ok(not any("熊猫" in str(s) for s in gpt["seen"]) and len(gpt["seen"]) <= 2, "新话题之后从头开始", gpt["seen"])

    # 私聊没有标记
    await rig.ctl(reset=1)
    await a.say("dm-ds", "在吗，帮我想个名字")
    ds = (await rig.log("ds"))[0]
    ok("群聊" not in ds["system"] and not any("〔" in str(s) for s in ds["seen"]), "私聊就是两个人说话", ds["seen"])

    # 断线补齐：离线期间的变化一条不少，也不重复
    b = await Dev(rig, "d2").on()
    await b.off()
    await a.say(g, "离线期间说的第一句", order=["gpt"])
    x = await a.say(g, "离线期间说的第二句", order=[])
    await rig.do("del", msgs=[x])
    await b.on()
    await a.until(lambda d: d.rev == b.rev, why="rev 对齐")
    same = {k: {i: r for i, r in v.items() if not r.get("gone")} for k, v in a.db.items()} == {k: {i: r for i, r in v.items() if not r.get("gone")} for k, v in b.db.items()}
    ok(same, "两台设备内容完全一致")

    # 同一条命令重复提交只算一次
    id = "op-same-1"
    for _ in range(3):
        async with rig.s.post(rig.base + "/api/do", json={"op": "send", "id": id, "conv": g, "msg": "msame00001", "text": "只算一次", "order": []}) as r:
            assert r.status == 200
    await asyncio.sleep(.1)
    ok(sum(m["text"] == "只算一次" for m in a.msgs(g)) == 1, "重复提交只算一次")

    # 主机在回答到一半时重启，起来后接着说完
    await rig.ctl(who="gem", delay=1.5)
    r = await a.say(g, "重启测试：成都", order=["gem", "ds"], wait=False)
    await a.until(lambda d: d.round(r), why="占位")
    rig.ph.kill()
    rig.ph.wait()
    await rig.ctl(who="gem", delay=0)
    rig.up_hub()
    await rig.ready()
    await a.on()
    await a.settle(r)
    ok([m["state"] for m in a.round(r)] == ["ok", "ok"], "主机被强行结束后，起来接着说完", a.round(r))

    # 未读
    await b.off()
    await b.on(conv=g, look=True)
    n0 = a.db["convs"]["dm-gpt"]["unread"]
    await b.say("dm-gpt", "你好啊，在忙吗")
    await a.until(lambda d: d.db["convs"]["dm-gpt"]["unread"] == n0 + 1, why="未读")
    ok(not a.db["convs"][g].get("unread"), "正在看的聊天不计未读")
    await b.ws.send_json({"t": "view", "conv": "dm-gpt", "on": True})
    await a.until(lambda d: d.db["convs"]["dm-gpt"]["unread"] == 0, why="读过后清零")
    ok(1, "一台设备读过，其他设备也清零")

    # 会话：新建、改名、换人、删除、反悔
    c = (await rig.do("conv.new", members=["gpt", "ds"], name="选型"))["conv"]
    await rig.do("conv.set", conv=c, members=["gpt", "ds", "gem"])
    await a.until(lambda d: len(d.db["convs"].get(c, {}).get("members", [])) == 3, why="换人")
    ok(a.db["convs"][c]["name"] == "选型", "自己起的名字不动")
    await a.say(c, "成都", order=["gpt"])
    u = await rig.do("conv.del", conv=c)
    await a.until(lambda d: d.db["convs"][c].get("gone"), why="删除会话")
    await rig.do("conv.undel", conv=c, msgs=u["undo"])
    await a.until(lambda d: not d.db["convs"][c].get("gone") and len(d.msgs(c)) == 2, why="恢复会话")
    ok(1, "删掉的聊天能连同消息一起恢复")

    # 搜索与历史
    async with rig.s.get(rig.base + "/api/search", params={"q": "鹤鸣茶社"}) as r:
        o = await r.json()
    ok(o["hits"] and "鹤鸣茶社" in o["hits"][0]["text"], "能搜到回答里的字", o)
    for i in range(70):
        await rig.do("send", conv="dm-gem", msg=f"mlong{i:05d}", text=f"第 {i} 条", order=[])
    d = await Dev(rig, "d3").on()
    low, n = d.low["dm-gem"], len(d.msgs("dm-gem"))
    ok(low > 0 and n == 40, "首次只给最近的", (low, n))
    got = {m["id"] for m in d.msgs("dm-gem")}
    while low:
        async with rig.s.get(rig.base + "/api/history", params={"conv": "dm-gem", "before": low}) as r:
            o = await r.json()
        assert not got & {m["id"] for m in o["msgs"]}
        got |= {m["id"] for m in o["msgs"]}
        low = o["low"]
    ok(len(got) == 70, "往上翻能取完，没有重复和缺口", len(got))

    # 加一位兼容接口的
    x = (await rig.do("ai.new", name="千问", base=rig.mock.removeprefix("http://") + "/compat", key="sk-compat"))["ai"]
    c = await rig.do("ai.check", ai=x)
    ok(c.get("said") == "在的", "兼容接口能接上，自动补 /v1，去掉思考过程", c)
    ok(a.db["ais"][x]["ways"]["compat"]["base"].endswith("/compat/v1"), "记下能用的地址", a.db["ais"][x])
    ok(c.get("model") == "qwen-local", "没选过模型时，跳过不是聊天用的", c)
    o = await rig.do("ai.join", ai=x, via="compat", key="sk-wrong", base=rig.mock + "/flat/v1")
    ok(o.get("code") == "key" and a.db["ais"][x]["ways"]["compat"]["base"].endswith("/compat/v1"), "有的家用 400 说密钥不对，也认得出来，原来的不动", o)
    await a.say("dm-" + x, "帮我看看这句话通不通顺")
    ok(a.msgs("dm-" + x)[-1]["text"] == "在。", "新加的能聊", a.msgs("dm-" + x))
    c2 = (await rig.do("conv.new", members=["gpt", x]))["conv"]
    c3 = (await rig.do("conv.new", members=["gem", x]))["conv"]
    await a.say(c2, "下个月去成都三天，怎么安排？", order=["gpt"])
    await a.until(lambda d: d.db["convs"][c2]["name"] == "成都三天怎么玩", why="自动起名")
    await rig.do("ai.set", ai=x, name="通义")
    await a.until(lambda d: d.db["ais"][x]["name"] == "通义", why="改名")
    ok(a.db["convs"][c2]["name"] == "成都三天怎么玩" and a.db["convs"][c3]["name"] == "Gemini、通义" and a.db["convs"]["dm-" + x]["name"] == "通义", "改了名字，按话题起的标题不动", [a.db["convs"][i]["name"] for i in (c2, c3, "dm-" + x)])
    for bad in ({"base": "", "key": "sk-x"}, {"base": rig.mock + "/compat/v1", "key": "这不是密钥"}):
        st, o = await rig.do("ai.new", ok=False, name="半截", **bad)
        ok(st == 400 and not any(v["name"] == "半截" for v in a.db["ais"].values()), "没填对就当没加过，不留空行", (st, o))
    await rig.do("ai.del", ai=x)
    await a.until(lambda d: d.db["ais"][x].get("gone"), why="去掉")
    ok(a.db["ais"][x]["name"] == "通义", "去掉后历史里仍认得名字")

    # 过了反悔期：正文清掉
    await asyncio.sleep(1.1)
    # 换个进程触发清理：重启主机
    rig.ph.terminate()
    rig.ph.wait()
    rig.up_hub()
    await rig.ready()
    await asyncio.sleep(.5)
    db = sqlite3.connect(rig.data / "qushui.db")
    left = db.execute("SELECT COUNT(*) FROM msgs WHERE gone=1 AND text!=''").fetchone()[0]
    ok(left == 0 and not db.execute("SELECT 1 FROM msgs WHERE text LIKE '%青椒%'").fetchone(), "过了反悔期，删掉的正文真的清除", left)
    db.close()
    errs = [ln for ln in (rig.data / "logs" / "hub.log").read_text("utf-8").splitlines() if " E " in ln or "Traceback" in ln]
    ok(not errs, "主机日志没有报错", errs[:5])


asyncio.run(main())
ok.end()
