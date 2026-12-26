"""测试用的架子：拉起模拟服务和一台干净的主机。"""
import asyncio
import atexit
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid

import aiohttp

HERE = pathlib.Path(__file__).parent
ROOT = HERE.parent


ALIVE = []


@atexit.register
def sweep():
    """测试中途出错也不留下进程，不然它们会一直占着安装目录。"""
    for p in ALIVE:
        if p.poll() is None:
            p.kill()


def free():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Rig:
    def __init__(self, data=None, quick=True, **env):
        self.data = pathlib.Path(data or tempfile.mkdtemp(prefix="qs-", dir=os.environ.get("QUSHUI_TMP")))
        self.keep = data is not None
        self.mock_port, self.port, self.lan_port = free(), free(), free()
        self.mock, self.base = f"http://127.0.0.1:{self.mock_port}", f"http://127.0.0.1:{self.port}"
        self.env = {**os.environ, "QUSHUI_DATA": str(self.data), "QUSHUI_PORT": str(self.port), "QUSHUI_LAN_PORT": str(self.lan_port), "QUSHUI_OPENAI": self.mock, "QUSHUI_OPENAI_AUTH": self.mock, "QUSHUI_GEMINI": self.mock,
                    "QUSHUI_DEEPSEEK": self.mock, "QUSHUI_DEV": "1", "QUSHUI_RUN_NAME": "QushuiTest", "NO_PROXY": "127.0.0.1,localhost", "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1", **({"QUSHUI_QUICK": "1"} if quick else {}), **env}
        self.procs = []

    def up_mock(self):
        self.pm = subprocess.Popen([sys.executable, "-B", str(HERE / "mock.py"), str(self.mock_port)], env=self.env, creationflags=subprocess.CREATE_NO_WINDOW)
        ALIVE.append(self.pm)

    def up_hub(self):
        self.err = open(self.data / "stderr.txt", "ab")
        self.ph = subprocess.Popen([sys.executable, "-B", "-m", "hub"], cwd=ROOT, env=self.env, stderr=self.err, creationflags=subprocess.CREATE_NO_WINDOW)
        ALIVE.append(self.ph)

    async def start(self):
        self.up_mock()
        self.up_hub()
        self.s = aiohttp.ClientSession()
        await self.ready()
        return self

    async def ready(self, sec=30):
        t = time.time()
        while time.time() - t < sec:
            try:
                async with self.s.get(self.base + "/api/ping") as r:
                    if r.status == 200:
                        return
            except aiohttp.ClientError:
                pass
            if self.ph.poll() is not None:
                raise RuntimeError("主机没起来：" + (self.data / "stderr.txt").read_text("utf-8", "replace")[-3000:])
            await asyncio.sleep(.05)
        raise RuntimeError("主机太慢")

    async def stop(self):
        await self.s.close()
        for p in (self.ph, self.pm):
            if p.poll() is None:
                p.terminate()
                p.wait(10)
        self.err.close()
        if not self.keep:
            shutil.rmtree(self.data, ignore_errors=True)

    # ---- 说话
    async def do(self, op, ok=True, to=None, **a):
        async with self.s.post((to or self.base) + "/api/do", json={"op": op, "id": uuid.uuid4().hex, **a}) as r:
            o = await r.json()
            if ok and r.status != 200:
                raise AssertionError((op, r.status, o))
            return o if ok else (r.status, o)

    async def ctl(self, **o):
        async with self.s.post(self.mock + "/ctl", json=o) as r:
            assert r.status == 200

    async def log(self, who=None, push=False):
        async with self.s.get(self.mock + "/log") as r:
            o = await r.json()
            return o["push"] if push else [x for x in o["log"] if who is None or x["who"] == who]

    async def keys(self):
        await self.do("ai.key", ai="gpt", via="key", key="sk-test-openai")
        await self.do("ai.key", ai="gem", via="key", key="AIza-test")
        await self.do("ai.key", ai="ds", via="key", key="sk-test-deepseek")
        return [await self.do("ai.check", ai=i) for i in ("gpt", "gem", "ds")]

    async def put(self, path, id=None, name=None, part=4 << 20):
        raw, id = pathlib.Path(path).read_bytes(), id or "f" + uuid.uuid4().hex[:16]
        at = 0
        while True:
            async with self.s.put(f"{self.base}/api/up/{id}", params={"o": at, "n": len(raw), "name": name or pathlib.Path(path).name}, data=raw[at:at + part]) as r:
                o = await r.json()
                assert r.status in (200, 409), (r.status, o)
                at = o["at"]
                if "file" in o:
                    return o["file"]


class Dev:
    """一台设备：和真正的客户端一样按 rev 跟上变化。"""

    def __init__(self, rig, dev="d1", base=None):
        self.rig, self.dev, self.base = rig, dev, base or rig.base
        self.db = {k: {} for k in ("ais", "convs", "msgs", "files")}
        self.rev, self.hub, self.low, self.sys, self.other = 0, None, {}, None, []
        self.bell = asyncio.Event()
        self.revs = []

    async def on(self, conv=None, look=True, cookies=None):
        self.ws = await self.rig.s.ws_connect(self.base.replace("http", "ws") + "/api/ws", headers=cookies or {})
        await self.ws.send_json({"t": "hi", "since": self.rev, "hub": self.hub, "dev": self.dev, "conv": conv, "on": look})
        self.synced = asyncio.Event()
        self.task = asyncio.create_task(self.pump())
        await asyncio.wait_for(self.synced.wait(), 10)
        return self

    async def off(self):
        self.task.cancel()
        await self.ws.close()

    async def pump(self):
        async for m in self.ws:
            o = json.loads(m.data)
            t = o["t"]
            if t == "hi":
                self.hub, self.sys, self.v = o["hub"], o["sys"], o["v"]
            elif t in ("s", "p"):
                if o.get("full"):
                    self.db = {k: {} for k in self.db}
                for k in self.db:
                    for r in o.get(k) or []:
                        old = self.db[k].get(r["id"])
                        assert not old or old["rev"] <= r["rev"], "倒退了"
                        self.db[k][r["id"]] = r
                self.low.update(o.get("low") or {})
                if t == "p":
                    assert o["rev"] >= self.rev
                    self.rev = o["rev"]
            elif t == "ok":
                self.rev = o["rev"]
                self.synced.set()
            elif t == "sys":
                self.sys = o["sys"]
            else:
                self.other.append(o)
            self.bell.set()

    async def until(self, fn, sec=12, why=""):
        t = time.time()
        while True:
            self.bell.clear()
            if v := fn(self):
                return v
            left = sec - (time.time() - t)
            if left <= 0:
                raise AssertionError(f"等不到：{why}\n" + json.dumps(self.msgs(None)[-6:], ensure_ascii=False, indent=1))
            try:
                await asyncio.wait_for(self.bell.wait(), min(left, 1))
            except asyncio.TimeoutError:
                pass

    def msgs(self, conv):
        return sorted((m for m in self.db["msgs"].values() if not m.get("gone") and (conv is None or m["conv"] == conv)), key=lambda m: m["seq"])

    def conv(self, kind="group"):
        return next(c for c in self.db["convs"].values() if c["kind"] == kind and not c.get("gone"))

    async def say(self, conv, text, order=None, files=None, wait=True, **kw):
        id = "m" + uuid.uuid4().hex[:16]
        await self.rig.do("send", conv=conv, msg=id, text=text, order=order, files=files or [], **kw)
        if wait:
            await self.settle(id)
        return id

    async def settle(self, id, sec=20):
        def over(d):
            m = d.db["msgs"].get(id)
            c = m and d.db["convs"].get(m["conv"])
            return m and not c.get("job")
        await self.until(over, sec, "这一轮结束")

    def round(self, id):
        return [m for m in self.msgs(None) if m["round"] == id and m["id"] != id]


class Check:
    def __init__(self):
        self.good, self.bad = 0, []

    def __call__(self, ok, name, got=""):
        if ok:
            self.good += 1
        else:
            self.bad.append(name)
            print("  ✗", name, str(got)[:600])

    def end(self):
        print(f"{self.good} 项通过" + (f"，{len(self.bad)} 项没过：{self.bad}" if self.bad else ""))
        sys.exit(1 if self.bad else 0)
