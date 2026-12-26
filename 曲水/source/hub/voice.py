"""在主机上听写。声音不离开你自己的设备。

模型是 SenseVoiceSmall（int8），一段一段地认：说话时每隔片刻重认当前这段，停顿就定下来。
"""
import asyncio
import concurrent.futures
import contextlib
import json
import logging
import os
import re
import time

from aiohttp import WSMsgType, web

from . import config

log = logging.getLogger("voice")
RATE = 16000
NAME = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"
URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{NAME}.tar.bz2"
SHA = "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e"
SIZE = 163_002_883


class Voice:
    def __init__(self, app):
        self.app, self.rec = app, None
        self.pool = concurrent.futures.ThreadPoolExecutor(1, "voice")
        self.fetching, self.bad, self.used = None, None, 0

    @property
    def dir(self):
        return config.MODELS / "sense-voice"

    @property
    def ready(self):
        return (self.dir / "model.int8.onnx").exists() and (self.dir / "tokens.txt").exists()

    def state(self):
        return {"ready": self.ready, "at": self.fetching, "bad": self.bad, "size": SIZE}

    def _load(self):
        if self.rec is None:
            import sherpa_onnx
            t = time.perf_counter()
            self.rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=str(self.dir / "model.int8.onnx"), tokens=str(self.dir / "tokens.txt"), num_threads=min(6, max(2, (os.cpu_count() or 4) // 2)), use_itn=True, language="auto")
            log.info("听写模型就绪，%.1f 秒", time.perf_counter() - t)
        self.used = time.time()
        return self.rec

    def _hear(self, x):
        """认一段，返回文字。只在自己的线程里跑。"""
        if len(x) < RATE * .25:
            return ""
        rec = self._load()
        s = rec.create_stream()
        s.accept_waveform(RATE, x)
        rec.decode_stream(s)
        return heard(s.result, x)

    async def hear(self, x):
        return await asyncio.get_running_loop().run_in_executor(self.pool, self._hear, x)

    async def warm(self):
        if self.ready:
            await asyncio.get_running_loop().run_in_executor(self.pool, self._load)

    async def early(self):
        """最近常说话的话，开机后先把模型备好，点下去就能用。"""
        if float(self.app.store.meta("voice", 0)) > time.time() - 14 * 86400:
            await asyncio.sleep(6)
            await self.warm()

    def rest(self):
        """六小时没用就把模型放下，腾出内存。"""
        if self.rec is not None and time.time() - self.used > 6 * 3600:
            self.rec = None

    # ---- 边说边认
    async def ws(self, req):
        ws = web.WebSocketResponse(heartbeat=20, max_msg_size=1 << 20)
        await ws.prepare(req)
        if not self.ready:
            await ws.send_json({"t": "none"})
            await ws.close()
            return ws
        import numpy as np
        ear, dirty, done = Ear(np), asyncio.Event(), False
        self.app.store.set_meta("voice", time.time())

        async def warm():
            """刚开机那次要从硬盘上装载好几秒，说一声；这期间说的话先攒着，一个字不丢。"""
            t = asyncio.ensure_future(self.warm())
            if not (await asyncio.wait({t}, timeout=1.4))[0]:
                with contextlib.suppress(ConnectionError):
                    await ws.send_json({"t": "load"})
                await t
                with contextlib.suppress(ConnectionError):
                    await ws.send_json({"t": "on"})
            await t
        load = asyncio.create_task(warm())

        async def think():
            """有新声音就认一次；认得慢就少认几次，不排队。"""
            while True:
                await dirty.wait()
                dirty.clear()
                while ear.out:                              # 认完了才拿走：这时按下“好了”，正在认的那句留给收尾再认，不会丢
                    t = await self.hear(ear.out[0][1])
                    ear.closed()
                    if t:
                        await ws.send_json({"t": "end", "text": t})
                if ear.talking and ear.fresh > RATE * .3:
                    ear.fresh = 0
                    await ws.send_json({"t": "part", "text": await self.hear(ear.now())})
                await asyncio.sleep(.12)
        job = asyncio.create_task(think())
        try:
            async for m in ws:
                if m.type == WSMsgType.BINARY:
                    ear.feed(np.frombuffer(m.data, "<i2").astype("float32") / 32768)
                    dirty.set()
                elif m.type == WSMsgType.TEXT and json.loads(m.data).get("t") == "stop":
                    done = True
                    break
            job.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await job
            await load
            if done:
                out = []
                ear.finish()
                while (seg := ear.closed()) is not None:
                    out.append(await self.hear(seg))
                await ws.send_json({"t": "end", "text": join(out)})
                await ws.send_json({"t": "bye"})
        except ConnectionError:
            pass
        finally:
            job.cancel()
            await ws.close()
        return ws

    # ---- 整段录音或视频
    async def file(self, path):
        """返回 [(秒, 文字)]。"""
        from .reader import film
        import numpy as np
        if not self.ready:
            return []
        ear, out, at, part = Ear(np, longest=20), [], 0, 600
        while True:                                         # 十分钟一截，几个小时的录音也不占多少内存
            x = await asyncio.to_thread(film.pcm, path, at, part)
            for i in range(0, len(x), RATE // 10):
                ear.feed(x[i:i + RATE // 10])
            at += part
            more = len(x) > RATE * (part - 5)
            if not more:
                ear.finish()
            while (seg := ear.closed(at=True)) is not None:
                if t := await self.hear(seg[1]):
                    out.append((seg[0] / RATE, t))
            if not more:
                return out

    # ---- 取模型
    async def fetch(self, a=None, req=None):
        """界面上点了才下载，来源和大小都写明。"""
        if self.ready or self.fetching is not None:
            return {}
        self.fetching, self.bad = 0, None
        self.app.spawn(self._fetch())
        return {}

    async def _fetch(self):
        import hashlib
        import tarfile
        tmp = config.MODELS / "~model.tar.bz2"
        config.MODELS.mkdir(parents=True, exist_ok=True)
        try:
            h, n, told = hashlib.sha256(), 0, 0
            async with self.app.net.s.get(URL) as r:
                r.raise_for_status()
                with open(tmp, "wb") as f:
                    async for chunk in r.content.iter_chunked(1 << 18):
                        f.write(chunk)
                        h.update(chunk)
                        n += len(chunk)
                        if (p := n * 100 // SIZE) != told:
                            told = self.fetching = p
                            self.app.tell_sys()
            if h.hexdigest() != SHA:
                raise ValueError("校验值不符")

            def unpack():
                self.dir.mkdir(parents=True, exist_ok=True)
                with tarfile.open(tmp, "r:bz2") as t:
                    for m in t:
                        name = m.name.rsplit("/", 1)[-1]
                        if m.isfile() and name in ("model.int8.onnx", "tokens.txt", "LICENSE"):
                            part = self.dir / ("~" + name)
                            with t.extractfile(m) as src, open(part, "wb") as out:
                                while b := src.read(1 << 20):
                                    out.write(b)
                            os.replace(part, self.dir / name)
            await asyncio.to_thread(unpack)
        except Exception as e:
            log.warning("模型没取到：%r", e)
            self.bad = "没有下载成功，再试一次"
        finally:
            tmp.unlink(missing_ok=True)
            self.fetching = None
            self.app.tell_sys()


class Ear:
    """按音量切句子：跟着环境噪声走的门限，停顿半秒多算一句。"""

    def __init__(self, np, longest=14):
        self.np, self.longest = np, longest * RATE
        self.buf, self.start = np.zeros(0, "float32"), 0       # 当前这段，和它在整段里的起点
        self.floor, self.quiet, self.talking, self.fresh, self.n = .004, 0, False, 0, 0
        self.out = []

    def feed(self, x):
        np = self.np
        for i in range(0, len(x), 1600):
            c = x[i:i + 1600]
            rms = float(np.sqrt(np.mean(c * c))) if len(c) else 0
            loud = rms > max(.0055, self.floor * 2.6)
            self.floor = self.floor * .97 + rms * .03 if not loud else self.floor * .999 + min(rms, .02) * .001
            self.buf = np.concatenate((self.buf, c))
            self.n += len(c)
            if loud:
                self.talking, self.quiet = True, 0
                self.fresh += len(c)
            elif self.talking:
                self.quiet += len(c)
                self.fresh += len(c) // 3
                if self.quiet > RATE * .62:
                    self.cut()
            else:
                keep = RATE * 3 // 10                       # 开口前留一点，第一个字才不会丢
                if len(self.buf) > keep:
                    self.buf = self.buf[-keep:]
            if len(self.buf) > self.longest:
                self.cut()

    def cut(self):
        if self.talking:
            self.out.append((self.n - len(self.buf), self.buf))
        self.buf, self.talking, self.quiet, self.fresh = self.buf[:0], False, 0, 0

    def now(self):
        return self.buf

    def closed(self, at=False):
        if not self.out:
            return None
        s = self.out.pop(0)
        return s if at else s[1]

    def finish(self):
        self.cut()


# 敲一下桌子、风扇声、背景音乐，模型也会编个短字出来。整段只有这么一个字，就当没人说话；
# 后一组真有人会这么说，再看声音像不像人声
GHOST = {"그", "i", "h", "the", "yeah", "う", "うん", "あ", "あい", "お", "おい", "おあ"}
MAYBE = {"ok", "okay", "oh", "o", "y", "嗯", "哦", "啊", "我", "はい"}


def heard(r, x):
    t = tidy(r.text)
    bare = re.sub(r"[\W_]+", "", t).lower()
    return "" if bare in GHOST or bare in MAYBE and voiced(x) < .25 else t


def voiced(x):
    """响的那些片段里，有几成带着人声的音高和泛音。真话在四成以上，杂音和提示音几乎是零。"""
    import numpy as np
    x = np.asarray(x[:RATE * 4], "float32")
    f = np.lib.stride_tricks.sliding_window_view(x, 640)[::160]
    f = f[np.sqrt((f * f).mean(1)) > max(.006, float(np.sqrt((x * x).mean())) * .5)]
    if not len(f):
        return 0
    p = np.abs(np.fft.rfft((f - f.mean(1, keepdims=True)) * np.hanning(640), 2048)) ** 2
    ac, band = np.fft.irfft(p), p[:, 8:512]                 # 60–4000 Hz
    pitch = ac[:, 40:229].max(1) > .42 * ac[:, 0]           # 70–400 Hz
    top, sums, rows = band.argmax(1), np.cumsum(np.pad(band, ((0, 0), (1, 0))), 1), np.arange(len(f))
    alone = (sums[rows, np.minimum(top + 6, 504)] - sums[rows, np.maximum(top - 5, 0)]) / sums[:, -1]
    return float((pitch & (alone < .8)).mean())             # 只有一个音的是提示音


def tidy(t):
    t = re.sub(r"<\|[^|]*\|>", "", t or "").strip()
    t = re.sub(r"(?<=[\u3400-\u9fff，。！？、])\s+(?=[\u3400-\u9fff])", "", t)
    return "" if re.fullmatch(r"[\s.,!?。，！？、]*", t) else t


def join(parts):
    out = ""
    for p in parts:
        if out and p and out[-1].isascii() and p[0].isascii():
            out += " "
        out += p
    return out
