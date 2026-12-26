"""用 ChatGPT 订阅登录。流程和字段照 OpenAI 的说明：
https://developers.openai.com/siwc/token-sharing-open-source/sign-in

登录页在主机的系统浏览器里打开，由你自己输入账号；这里只保存换回来的令牌。
"""
import asyncio
import base64
import hashlib
import html
import json
import logging
import secrets
import time
import urllib.parse
import uuid

from aiohttp import web

from .. import config
from ..net import Dead, Flaky

log = logging.getLogger("chatgpt")
RESOURCE = "https://api.openai.com/v1"
SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
NEED = "chatgpt.tokens.use.direct"
GONE = {"invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"}


class Gone(Dead):
    """对方明说这份登录已经作废。"""


def b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64u(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class ChatGPT:
    def __init__(self, app):
        self.app, self.pending, self.lock, self.keys = app, {}, asyncio.Lock(), None

    def _slot(self, id):
        return f"{id}.plan"

    def signed(self, id):
        return bool((self.app.vault.get(self._slot(id)) or {}).get("refresh"))

    def who(self, id):
        return (self.app.vault.get(self._slot(id)) or {}).get("email")

    @property
    def redirect(self):
        return f"http://127.0.0.1:{self.app.port}/auth/callback"

    def host_id(self):
        h = self.app.vault.get("chatgpt.host")
        if not h:
            h = f"urn:uuid:{uuid.uuid4()}"
            self.app.vault.set("chatgpt.host", h)
        return h

    # ---- 登录
    def begin(self, id):
        """拼出登录页地址。"""
        old = self.app.vault.get(self._slot(id)) or {}
        verifier, state, nonce = secrets.token_urlsafe(48), secrets.token_urlsafe(24), secrets.token_urlsafe(24)
        q = {
            "client_id": old.get("client") or "dynamic_agent_client", "ext_agent_host_id": self.host_id(), "response_type": "code",
            "redirect_uri": self.redirect, "scope": SCOPE, "resource": RESOURCE, "state": state, "nonce": nonce,
            "code_challenge_method": "S256", "code_challenge": b64u(hashlib.sha256(verifier.encode()).digest()),
        }
        if not old.get("client"):
            q["agent_name_hint"] = "Qushui"
        self.pending = {k: v for k, v in self.pending.items() if v["at"] > time.time() - 1800}
        self.pending[state] = {"id": id, "verifier": verifier, "nonce": nonce, "client": old.get("client"), "at": time.time(), "redirect": q["redirect_uri"]}
        return config.OPENAI_AUTH + "/api/accounts/authorize?" + urllib.parse.urlencode(q)

    async def callback(self, req):
        q = req.query
        p = self.pending.pop(q.get("state", ""), None)
        if not p:
            return page("这次登录已经过期", "回到曲水，再点一次登录。", 400)
        if q.get("error"):
            self.app.login_done(p["id"], False)
            return page("没有登录", "你取消了授权，什么都没有改变。" if q["error"] == "access_denied" else "对方回了：" + html.escape(q['error'][:80]), 400)
        client = q.get("client_id") or p["client"]
        if not client or (p["client"] and client != p["client"]):
            return page("登录没有完成", "没有拿到这台电脑的登记编号，请再试一次。", 400)
        try:
            tok = await self._ask({"grant_type": "authorization_code", "client_id": client, "code": q.get("code", ""), "code_verifier": p["verifier"], "redirect_uri": p["redirect"], "resource": RESOURCE})
            who = await self._verify(tok["id_token"], client, p["nonce"])
        except Exception as e:                              # 包括签名对不上
            log.warning("登录没有完成：%r", e)
            self.app.login_done(p["id"], False)
            return page("登录没有完成", getattr(e, "text", "") or "请回到曲水再试一次。", 400)
        self._save(p["id"], tok, {"client": client, "email": who.get("email"), "sub": who.get("sub")})
        ok = NEED in (tok.get("scope") or "").split()
        self.app.login_done(p["id"], ok, None if ok else "登录好了，但没有允许使用订阅额度。再登录一次，在授权页把它勾上。")
        return page("登录好了" if ok else "还差一步", "可以关掉这一页，回到曲水。" if ok else "授权时没有勾选使用订阅额度。回到曲水再登录一次就行。")

    def _save(self, id, tok, extra):
        old = self.app.vault.get(self._slot(id)) or {}
        t = time.time()
        self.app.vault.set(self._slot(id), {
            **old, **extra, "access": tok["access_token"], "refresh": tok.get("refresh_token") or old.get("refresh"), "id": tok.get("id_token") or old.get("id"),
            "scope": tok.get("scope") or old.get("scope"), "exp": t + float(tok.get("expires_in") or 3600), "early": early(tok.get("earliest_refresh_at")), "at": t})

    async def _ask(self, form):
        st, hd, o = await self.app.net.json("POST", config.OPENAI_AUTH + "/api/accounts/oauth/token", data=form)
        if st == 200 and o.get("access_token"):
            return o
        e = o.get("error")
        code = e.get("code") or e.get("type") if isinstance(e, dict) else str(e or "")
        if st == 200 or st >= 500 or st in (408, 429):
            raise Flaky(f"登录服务回了 {st}")
        if code in GONE:
            raise Gone("的登录过期了，要重新登录一次。", "login", f"{st} {code}")
        raise Dead("的登录服务拒绝了这次请求，可能是地区或网络的限制。" if st == 403 else "的登录没有通过。", "login", f"{st} {code}")

    async def _verify(self, jwt, client, nonce):
        """核对 ID 令牌：签名、签发者、受众、时效、nonce。"""
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import padding, rsa
        head, body, sig = jwt.split(".")
        h, c = json.loads(unb64u(head)), json.loads(unb64u(body))
        if h.get("alg") != "RS256":
            raise ValueError("alg")
        for fresh in (False, True):
            if self.keys is None or fresh:
                st, _, o = await self.app.net.json("GET", config.OPENAI_AUTH + "/.well-known/jwks.json")
                self.keys = {k["kid"]: k for k in o.get("keys", [])} if st == 200 else {}
            if h.get("kid") in self.keys:
                break
        k = self.keys[h["kid"]]
        pub = rsa.RSAPublicNumbers(int.from_bytes(unb64u(k["e"]), "big"), int.from_bytes(unb64u(k["n"]), "big")).public_key()
        pub.verify(unb64u(sig), f"{head}.{body}".encode(), padding.PKCS1v15(), hashes.SHA256())
        aud = c.get("aud")
        if c.get("iss", "").rstrip("/") != "https://auth.openai.com" or client not in (aud if isinstance(aud, list) else [aud]) or c.get("nonce") != nonce or c.get("exp", 0) < time.time() - 60:
            raise ValueError("claims")
        return c

    # ---- 用
    async def token(self, id, force=False):
        """拿一个有效的访问令牌。换令牌时旧的随即作废，所以中途有人按了停下，也要把新的收好。"""
        return await asyncio.shield(self.app.spawn(self._token(id, force), quiet=True))

    async def _token(self, id, force):
        """快过期才换，换的时候排队，免得互相作废。"""
        async with self.lock:
            d = self.app.vault.get(self._slot(id)) or {}
            if not d.get("refresh"):
                raise Dead("还没有接入。", "none")
            t = time.time()
            if d.get("access") and not force and (d["exp"] - t > 300 or (d["exp"] - t > 30 and t < d.get("early", 0))):
                return d["access"]
            try:
                tok = await self._ask({"grant_type": "refresh_token", "client_id": d["client"], "refresh_token": d["refresh"], "resource": RESOURCE})
            except Gone:                                    # 别的毛病，比如换了网络被拒，登录还留着
                self.app.vault.set(self._slot(id), {k: d.get(k) for k in ("client", "email", "sub")})
                self.app.touch_ai(id)
                raise
            self._save(id, tok, {})
            return tok["access_token"]

    async def sign_out(self, id):
        d = self.app.vault.get(self._slot(id)) or {}
        self.app.vault.set(self._slot(id), {k: d.get(k) for k in ("client", "email", "sub")} if d.get("client") else None)
        if d.get("refresh"):
            for i in range(3):
                try:
                    st, _, _ = await self.app.net.json("POST", config.OPENAI_AUTH + "/api/accounts/oauth/revoke", data={"token": d["refresh"], "token_type_hint": "refresh_token", "client_id": d["client"]}, timeout=15)
                    if st < 500:
                        return True
                except Flaky:
                    pass
                await asyncio.sleep(1 + i)
            return False
        return True


def early(v):
    """earliest_refresh_at 可能是秒数，也可能是时间文本。"""
    if isinstance(v, (int, float)):
        return float(v)
    try:
        import datetime
        return datetime.datetime.fromisoformat(str(v).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0


def page(title, body, status=200):
    doc = f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>曲水</title>
<style>:root{{color-scheme:light dark}}body{{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;font:16px/1.7 system-ui,"Microsoft YaHei UI",sans-serif;background:light-dark(#dfe9e5,#0b110f);color:light-dark(#1b2623,#e4ebe8)}}b{{font-size:18px;font-weight:600}}p{{margin:6px 0 0;color:light-dark(#465751,#a9b6b0)}}</style>
<b>{title}</b><p>{body}</p></html>"""
    return web.Response(text=doc, content_type="text/html", status=status)
