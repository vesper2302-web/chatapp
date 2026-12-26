"""和这台 Windows 打交道：开机自启、不让它睡着、局域网入口、更新。"""
import asyncio
import ctypes
import io
import json
import logging
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import time
import winreg
import zipfile

from aiohttp import ClientTimeout, web

from . import config
from .util import Oops, now

log = logging.getLogger("desk")
RUN = r"Software\Microsoft\Windows\CurrentVersion\Run"
NAME = os.environ.get("QUSHUI_RUN_NAME") or "Qushui"
EXE = config.BASE / "Qushui.exe"


# ---- 开机自启
def autostart():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN) as k:
            return str(EXE).lower() in winreg.QueryValueEx(k, NAME)[0].lower()
    except OSError:
        return False


def set_autostart(on):
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN) as k:
        if on:
            winreg.SetValueEx(k, NAME, 0, winreg.REG_SZ, f'"{EXE}" --hidden')
        else:
            try:
                winreg.DeleteValue(k, NAME)
            except FileNotFoundError:
                pass


def awake(on):
    """要求系统别自动睡眠（屏幕照常会关）。主机退出就失效。"""
    ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | (0x1 if on else 0))


# ---- 局域网
_seen = (0, [])


def addresses():
    """这台电脑在家里网络上的地址，像路由器分的排前面。查一次管二十秒。"""
    global _seen
    if time.monotonic() - _seen[0] > 20 or not _seen[1]:
        _seen = (time.monotonic(), _addresses())
    return _seen[1]


def _addresses():
    try:
        ips = socket.gethostbyname_ex(socket.gethostname())[2]
    except OSError:
        ips = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))
            ips.insert(0, s.getsockname()[0])
    except OSError:
        pass
    good = [ip for ip in dict.fromkeys(ips) if re.match(r"192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.", ip)]
    return sorted(good, key=lambda ip: (not ip.startswith("192.168."), ip.startswith("172.")))


class Lan:
    """同一个 Wi-Fi 下用的入口。要配对，默认关着。"""

    def __init__(self, app, make):
        self.app, self.make, self.runner, self.port = app, make, None, None

    async def on(self):
        if self.runner:
            return
        runner = web.AppRunner(self.make(True), access_log=None, shutdown_timeout=2)
        await runner.setup()
        for port in range(config.LAN_PORT, config.LAN_PORT + 20):
            try:
                await web.TCPSite(runner, "0.0.0.0", port).start()
                self.runner, self.port = runner, port
                return
            except OSError:
                continue
        await runner.cleanup()
        raise Oops("找不到可用的端口")

    async def off(self):
        if self.runner:
            r, self.runner, self.port = self.runner, None, None
            await r.cleanup()

    def state(self):
        ips = addresses() if self.runner else []
        return {"on": 1 if self.runner else 0, "url": f"http://{ips[0]}:{self.port}" if ips else None, "more": [f"http://{ip}:{self.port}" for ip in ips[1:4]],
                "devs": [{"id": k, "name": d.get("name"), "at": d.get("at")} for k, d in self.app.store.devices().items() if d.get("via") == "lan"]}


def qr(text):
    """二维码画成一条路径，界面上按主题上色。"""
    import segno
    rows = [bytes(r) for r in segno.make(text, error="m", boost_error=False).matrix]
    d = "".join(f"M{x} {y}h1v1h-1z" for y, r in enumerate(rows) for x, on in enumerate(r) if on)
    return {"n": len(rows), "d": d}


# ---- 更新
def _inside(z):
    """更新包里 app/ 的内容。只认规矩的路径。"""
    names = {}
    for i in z.infolist():
        n = i.filename.replace("\\", "/")
        if i.is_dir():
            continue
        if ":" in n or any(s in ("", ".", "..") for s in n.split("/")):
            raise Oops("更新包里有奇怪的路径，没有安装")
        for top in ("app/", "Qushui/app/"):                 # 后一种是完整版压缩包，只取程序那部分
            if n.startswith(top):
                names[n[len(top):]] = i
    return names


def look_package(path):
    try:
        with zipfile.ZipFile(path) as z:
            names = _inside(z)
            v = json.loads(z.read(names["version.json"]))["version"]
            if "hub/__main__.py" not in names or "web/index.html" not in names:
                raise KeyError
            return v
    except (KeyError, ValueError, zipfile.BadZipFile):
        raise Oops("这不是曲水的更新包")


def install_package(path):
    """先解到旁边，再整个换过去。旧版留一份，新版起不来时由窗口程序换回。"""
    v, new, old = look_package(path), config.BASE / "app.new", config.BASE / "app.old"
    shutil.rmtree(new, ignore_errors=True)
    with zipfile.ZipFile(path) as z:
        for n, i in _inside(z).items():
            out = new / n
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(z.read(i))
    (config.BASE / "update.json").write_text(json.dumps({"from": config.VERSION, "to": v, "at": now()}), "utf-8")
    return v


# ---- 视频组件：网站常变，yt-dlp 要跟着新
PARTS = config.DATA / "parts"


def use_parts():
    """有单独更新过的 yt-dlp 就用它。启动时最先调用。"""
    try:
        d = PARTS / json.loads((PARTS / "yt-dlp.json").read_text("utf-8"))["dir"]
        if (d / "yt_dlp" / "version.py").exists():
            sys.path.insert(0, str(d))
    except Exception:
        pass


def film_version():
    try:
        from yt_dlp.version import __version__
        return __version__
    except Exception:
        return None


async def update_film(app):
    """从 PyPI 取最新的 yt-dlp 和它配套的脚本，核对校验值后放进 data/parts。"""
    import hashlib

    async def meta(name, ver=None):
        st, _, o = await app.net.json("GET", f"https://pypi.org/pypi/{name}/" + (f"{ver}/" if ver else "") + "json")
        if st != 200:
            raise Oops("没有连上 PyPI")
        w = next(u for u in o["urls"] if u["packagetype"] == "bdist_wheel" and u["filename"].endswith("-none-any.whl"))
        return o["info"], w

    async def wheel(w):
        async with app.net.s.get(w["url"], timeout=ClientTimeout(total=300, sock_connect=20)) as r:
            raw = await r.read()
        if hashlib.sha256(raw).hexdigest() != w["digests"]["sha256"]:
            raise Oops("下载的文件校验不符，没有使用")
        return zipfile.ZipFile(io.BytesIO(raw))
    info, w = await meta("yt-dlp")
    if info["version"] == film_version():
        return {"v": info["version"], "same": 1}
    ejs = next((m[1] for r in info.get("requires_dist") or [] if (m := re.match(r"yt[-_]dlp[-_]ejs\s*\(?==\s*([\w.]+)", r))), None)
    wheels = [await wheel(w)] + ([await wheel((await meta("yt-dlp-ejs", ejs))[1])] if ejs else [])
    d = PARTS / f"yt-dlp-{info['version']}"

    def unpack():
        shutil.rmtree(d, ignore_errors=True)
        for z in wheels:
            for i in z.infolist():
                if not i.is_dir() and re.match(r"yt_dlp(_ejs)?/", i.filename) and ".." not in i.filename:
                    out = d / i.filename
                    out.parent.mkdir(parents=True, exist_ok=True)
                    out.write_bytes(z.read(i))
        (PARTS / "yt-dlp.json").write_text(json.dumps({"dir": d.name}), "utf-8")
    await asyncio.to_thread(unpack)
    return {"v": info["version"]}


def show_folder(path):
    subprocess.Popen(["explorer.exe", str(path)])


def open_url(url):
    if not url.startswith(("https://", "http://127.0.0.1")):
        raise Oops("地址不对")
    os.startfile(url)
