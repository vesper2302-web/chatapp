"""谁能进来。

本机：127.0.0.1 / localhost。
自己的其他设备：经 tailscale serve 转进来，身份头里的登录名必须和这台电脑的相同。
同一个 Wi-Fi：另一个端口，要先用配对码换到设备令牌。
"""
import hashlib
import hmac
import secrets
import time

from aiohttp import web

from . import util

LOCAL = {"127.0.0.1", "localhost", "[::1]"}
COOKIE = "qs"
YEAR = 400 * 86400


def _hash(t):
    return hashlib.sha256(t.encode()).hexdigest()


def split_host(h):
    h = (h or "").strip().lower()
    if h.startswith("["):
        name, _, port = h.partition("]")
        return name + "]", port.removeprefix(":")
    name, _, port = h.partition(":")
    return name.rstrip("."), port


class Access:
    def __init__(self, app):
        self.app = app
        self.codes = {}          # 配对码 -> 过期时间
        self.tries = []          # 最近的错误尝试

    # ---- 判断来路
    def who(self, req):
        host, _ = split_host(req.headers.get("Host"))
        if req.app.get("lan"):
            dev = self.by_token(req.cookies.get(COOKIE))
            return ("lan", dev) if dev else None
        if host in LOCAL:
            if "Tailscale-User-Login" in req.headers or "X-Forwarded-For" in req.headers:
                return None
            return ("local", None)
        t = self.app.tail
        if t.dns and host == t.dns and t.login and hmac.compare_digest(req.headers.get("Tailscale-User-Login", "").lower().encode(), t.login.lower().encode()):
            return ("tail", None)
        t.nudge()
        return None

    @staticmethod
    def same_origin(req):
        """别的网页不能借用户的浏览器来下命令。"""
        o = req.headers.get("Origin")
        if o is not None:
            return o.split("://")[-1].lower() == req.headers.get("Host", "").lower()
        site = req.headers.get("Sec-Fetch-Site")
        if site in (None, "same-origin", "none"):
            return True
        return req.method == "GET" and req.headers.get("Sec-Fetch-Mode") == "navigate" and req.headers.get("Sec-Fetch-Dest") in ("document", None)

    # ---- 局域网配对
    def new_code(self):
        """二维码里的长码和六位数是一对，用掉一个，另一个也作废。"""
        long, short = secrets.token_urlsafe(18), f"{secrets.randbelow(10 ** 6):06d}"
        self.codes = dict.fromkeys((long, short), time.time() + 600)
        return long, short

    def pair(self, code, name=""):
        """配对码只能用一次。成功返回新设备的 (id, 令牌, 安装钥匙)。"""
        t = time.time()
        self.tries = [x for x in self.tries if x > t - 600]
        if len(self.tries) >= 12:
            raise util.Oops("试得太多了，过十分钟再来", "slow", 429)
        code = (code or "").strip()
        if self.codes.get(code, 0) < t:
            self.tries.append(t)
            raise util.Oops("配对码不对，或者已经过期", "code", 403)
        self.codes = {}
        id, tok, key = util.uid("d"), secrets.token_urlsafe(32), secrets.token_urlsafe(24)
        self.app.store.put_device(id, {"name": name[:60], "tok": _hash(tok), "key": key, "at": util.now(), "via": "lan"})
        return id, tok, key

    def by_token(self, tok):
        if not tok:
            return None
        h = _hash(tok)
        for id, d in self.app.store.devices().items():
            if hmac.compare_digest(d.get("tok", ""), h):
                return id
        return None

    def by_key(self, key):
        """装到主屏幕的图标带着安装钥匙，换一个新令牌。"""
        for id, d in self.app.store.devices().items():
            if d.get("key") and hmac.compare_digest(d["key"], key or ""):
                tok = secrets.token_urlsafe(32)
                self.app.store.put_device(id, {**d, "tok": _hash(tok)})
                return id, tok
        return None

    @staticmethod
    def set_cookie(resp, tok):
        resp.set_cookie(COOKIE, tok, max_age=YEAR, httponly=True, samesite="Lax", path="/")


OPEN = {"/pair", "/pair.js", "/api/pair", "/icon.png", "/apple-touch-icon.png", "/favicon.ico"}


@web.middleware
async def guard(req, handler):
    app = req.app["hub"]
    if not app.access.same_origin(req):
        return web.json_response({"error": "来路不对", "code": "origin"}, status=403)
    who = app.access.who(req)
    lan = req.app.get("lan")
    if who is None and lan and req.path == "/" and (key := req.query.get("k")):
        # 扫码进来，或从主屏幕图标打开
        hit = app.access.by_key(key)
        if not hit:
            try:
                id, tok, _ = app.access.pair(key, device_name(req.headers.get("User-Agent", "")))
                hit = (id, tok)
            except util.Oops:
                hit = None
        if hit:
            resp = web.HTTPFound("/")
            app.access.set_cookie(resp, hit[1])
            return resp
    if who is None and not (lan and req.path in OPEN):
        if lan and req.path == "/":
            return web.HTTPFound("/pair")
        return web.json_response({"error": "这台设备还没有连上", "code": "who"}, status=401 if lan else 403)
    req["who"] = who
    try:
        resp = await handler(req)
    except util.Oops as e:
        return web.json_response({"error": e.text, "code": e.code}, status=e.status)
    return resp


def device_name(ua):
    for k, n in (("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android 手机"), ("Macintosh", "Mac"), ("Windows", "Windows 电脑")):
        if k in ua:
            return n
    return "一台设备"
