"""把网页客户端发给各台设备。

静态资源都在 /a/<版本>/ 下，可以永久缓存；版本号由内容算出来，文件一变，各端就知道有新版。
"""
import asyncio
import gzip
import hashlib
import json
import mimetypes

from aiohttp import web

from . import config

TEXT = {".js", ".css", ".html", ".svg", ".json", ".webmanifest"}
TYPES = {".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".ico": "image/x-icon", ".webp": "image/webp"}


class Web:
    def __init__(self, app):
        self.app, self.files, self.version, self._stamp = app, {}, "0", None
        self.load()

    def _look(self):
        return tuple(sorted((str(p), s.st_mtime_ns, s.st_size) for p in config.WEB.rglob("*") if p.is_file() and (s := p.stat())))

    def load(self):
        """读进内存。返回内容有没有变。"""
        stamp = self._look()
        if stamp == self._stamp:
            return False
        files, h = {}, hashlib.sha256()
        for p in sorted(config.WEB.rglob("*")):
            if not p.is_file() or p.name.endswith(".LICENSE"):
                continue
            name, raw = p.relative_to(config.WEB).as_posix(), p.read_bytes()
            h.update(name.encode() + b"\0" + raw)
            files[name] = [raw, None, TYPES.get(p.suffix) or mimetypes.guess_type(p.name)[0] or "application/octet-stream", p.suffix in TEXT]
        version = f"{config.VERSION}-{h.hexdigest()[:8]}"
        self.files, self._stamp = files, stamp
        changed, self.version = version != self.version, version
        return changed

    async def watch(self):
        """文件换了就告诉各端。"""
        while True:
            await asyncio.sleep(1.5 if config.DEV else 6)
            try:
                if await asyncio.to_thread(self._look) != self._stamp:
                    await asyncio.sleep(.8)             # 等它写完
                    if self.load():
                        self.app.sync.tell({"t": "new", "v": self.version})
            except OSError:
                pass

    def _send(self, req, raw, mime, head, zipped=None):
        body = raw
        if zipped and "gzip" in req.headers.get("Accept-Encoding", ""):
            body, head = zipped, {**head, "Content-Encoding": "gzip"}
        if mime.startswith("text/") or mime.endswith(("json", "xml")):
            mime += "; charset=utf-8"
        return web.Response(body=body, headers={"Content-Type": mime, "X-Content-Type-Options": "nosniff", "Vary": "Accept-Encoding", **head})

    # ---- 各个入口
    async def index(self, req):
        host = req.headers.get("Host", "")
        head = {
            "Cache-Control": "no-cache", "Referrer-Policy": "same-origin", "Cross-Origin-Opener-Policy": "same-origin",
            "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
            "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; "
                                       f"connect-src 'self' ws://{host} wss://{host}; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"}
        page = self.files["index.html"][0].decode("utf-8").replace("{{v}}", self.version)
        raw = page.encode()
        return self._send(req, raw, "text/html", head, gzip.compress(raw, 6))

    async def asset(self, req):
        f = self.files.get(req.match_info["path"])
        if not f:
            raise web.HTTPNotFound()
        raw, zipped, mime, text = f
        if text and zipped is None:
            zipped = f[1] = await asyncio.to_thread(gzip.compress, raw, 6)
        same = req.match_info["v"] == self.version
        return self._send(req, raw, mime, {"Cache-Control": "public, max-age=31536000, immutable" if same else "no-store"}, zipped)

    async def sw(self, req):
        shell = [n for n in self.files if n.endswith((".js", ".css", ".woff2", ".svg")) and not n.startswith("vendor/hl/") and n != "sw.js"]
        head = f"const V = {json.dumps(self.version)};\nconst SHELL = {json.dumps(['/', *(f'/a/{self.version}/{n}' for n in shell)])};\n"
        return self._send(req, head.encode() + self.files["sw.js"][0], "text/javascript", {"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"})

    async def manifest(self, req):
        start = "/"
        if req.get("who") and req["who"][0] == "lan":
            start = "/?k=" + (self.app.store.devices().get(req["who"][1]) or {}).get("key", "")
        o = {
            "id": "/", "name": "曲水", "short_name": "曲水", "description": "和几位 AI 一起聊", "lang": "zh-CN", "start_url": start, "scope": "/",
            "display": "standalone", "background_color": "#e6eeeb", "theme_color": "#e6eeeb", "orientation": "any",
            "icons": [{"src": f"/a/{self.version}/icons/{n}.png", "sizes": f"{s}x{s}", "type": "image/png", "purpose": p} for n, s, p in (("192", 192, "any"), ("512", 512, "any"), ("mask", 512, "maskable"))]}
        return self._send(req, json.dumps(o, ensure_ascii=False).encode(), "application/manifest+json", {"Cache-Control": "no-cache"})

    async def icon(self, req):
        name = {"/favicon.ico": "icons/32.png", "/apple-touch-icon.png": "icons/180.png"}.get(req.path, "icons/192.png")
        f = self.files.get(name)
        if not f:
            raise web.HTTPNotFound()
        return self._send(req, f[0], "image/png", {"Cache-Control": "public, max-age=86400"})
