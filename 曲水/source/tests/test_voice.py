"""听写：边说边出字，停顿就定下来；整段录音也能转成文字。需要语音模型。"""
import asyncio
import json
import os
import pathlib
import re
import sys
import time
import wave

from kit import Check, Dev, Rig

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from hub import config

ok = Check()
V = pathlib.Path(__file__).resolve().parent / "voice"       # 两段合成的人声，内容在 say.txt


def pcm(p):
    with wave.open(str(p)) as w:
        assert w.getframerate() == 16000 and w.getnchannels() == 1
        return w.readframes(w.getnframes())


async def dictate(rig, raw, speed=1.0, kinds=None):
    out, parts, times = [], [], []
    async with rig.s.ws_connect(rig.base.replace("http", "ws") + "/api/voice") as ws:
        t0 = time.time()

        async def feed():
            quiet = b"\0" * 3200
            data = quiet * 3 + raw + quiet * 2
            for i in range(0, len(data), 3200):
                await ws.send_bytes(data[i:i + 3200])
                await asyncio.sleep(.1 / speed)
            await ws.send_json({"t": "stop"})
            times.append(time.time())
        f = asyncio.create_task(feed())
        async for m in ws:
            o = json.loads(m.data)
            if kinds is not None:
                kinds.append(o["t"])
            if o["t"] == "part":
                parts.append((round(time.time() - t0, 2), o["text"]))
            elif o["t"] == "end":
                out.append(o["text"])
            elif o["t"] == "bye":
                break
        await f
        return out, parts, time.time() - times[0]


async def cold():
    """刚开机，模型从硬盘上装载要好几秒。"""
    import types
    import aiohttp
    from aiohttp import web
    from hub.voice import Voice
    v = Voice(types.SimpleNamespace(store=types.SimpleNamespace(set_meta=lambda *a: None)))
    real = v._load
    v._load = lambda: (time.sleep(0 if v.rec else 3), real())[1]
    app = web.Application()
    app.router.add_get("/api/voice", v.ws)
    run = web.AppRunner(app)
    await run.setup()
    site = web.TCPSite(run, "127.0.0.1", 0)
    await site.start()
    async with aiohttp.ClientSession() as s:
        here = types.SimpleNamespace(s=s, base="http://127.0.0.1:%d" % site._server.sockets[0].getsockname()[1])
        kinds = []
        text = "".join((await dictate(here, pcm(V / "say0.wav"), 1.5, kinds))[0])
        ok(kinds[:2] == ["load", "on"], "模型要装载几秒时先说一声", kinds)
        ok("成都" in text and "预算" in text, "装载时说的话也没有丢", text)
        kinds = []
        await dictate(here, pcm(V / "say0.wav"), 3, kinds)
        ok("load" not in kinds and "part" in kinds, "装好以后就不提了", kinds)
        # 一句话刚说完、正在认的时候按下“好了”
        busy, hear = asyncio.Event(), v._hear
        loop = asyncio.get_running_loop()
        v._hear = lambda x: (loop.call_soon_threadsafe(busy.set), time.sleep(.4), hear(x))[2]
        async with s.ws_connect(here.base.replace("http", "ws") + "/api/voice") as ws:
            await ws.send_bytes(pcm(V / "say1.wav") + b"\0" * 32000)
            await busy.wait()
            await ws.send_json({"t": "stop"})
            got = [json.loads(m.data) async for m in ws]
        text = " ".join(o.get("text", "") for o in got if o["t"] == "end")
        ok("compare" in text.lower() and text.lower().count("cheaper") == 1 and got[-1]["t"] == "bye", "正在认的那句，这时按下“好了”也不会丢", got)
        async with s.ws_connect(here.base.replace("http", "ws") + "/api/voice") as ws:
            await ws.send_bytes(b"\0" * 3200)
    await run.cleanup()


async def main():
    rig = await Rig(QUSHUI_MODELS=str(config.MODELS)).start()
    try:
        a = await Dev(rig).on()
        ok(a.sys["voice"]["ready"], "找到语音模型")
        await dictate(rig, b"\0" * 3200, 9)                  # 先热起来
        zh, parts, tail = await dictate(rig, pcm(V / "say0.wav"), 1.5)
        text = "".join(zh)
        print("   ", zh, f"末尾 {tail * 1000:.0f} ms，中途 {len(parts)} 次", parts[:3])
        ok("成都" in text and "三天" in re.sub("3", "三", text) and "预算" in text, "中文听得准", text)
        ok(len(parts) >= 5 and parts[0][0] < 1.6, "说话时就有字出来", parts[:3])
        ok(tail < 1.2, "说完很快定下来", tail)
        en, _, _ = await dictate(rig, pcm(V / "say1.wav"), 3)
        ok("compare" in " ".join(en).lower() and "cheaper" in " ".join(en).lower(), "英文也行", en)
        no, _, _ = await dictate(rig, b"\0" * 32000, 4)
        ok("".join(no) == "", "没说话就没有字", no)
        import numpy as np
        rng, n = np.random.default_rng(7), 14400
        def knock(k, a):
            x = .003 * rng.standard_normal(n)
            x[3000:] += a * np.exp(-np.arange(n - 3000) / (16000 * k)) * rng.standard_normal(n - 3000)
            return x
        tone = .2 * np.sin(2 * np.pi * 440 * np.arange(n) / 16000)
        bangs = b"".join((np.clip(x, -1, 1) * 32000).astype("<i2").tobytes() + b"\0" * 32000 for x in (knock(.03, .5), tone, knock(.12, .3), knock(.008, .4)))
        no, _, _ = await dictate(rig, bangs, 3)
        ok("".join(no) == "", "敲桌子、提示音不会冒出字来", no)
        # 录音文件
        await rig.keys()
        f = await rig.put(V / "say0.wav")
        ok(f["kind"] == "audio" and "录音" in f["label"], "认出录音", f)
        await a.say("dm-gpt", "这段录音说了什么", files=[f["id"]])
        seen = (await rig.log("gpt"))[-1]["seen"]
        ok(any("成都" in str(s) for s in seen), "录音转成文字给 AI", seen)
    finally:
        log = (rig.data / "logs" / "hub.log").read_text("utf-8")
        await rig.stop()
    print("\n".join("    " + x for x in log.splitlines() if "voice" in x))
    ok(" E " not in log, "主机日志没有报错", log[-1500:])


async def both():
    await asyncio.gather(main(), cold())


asyncio.run(both())
ok.end()
