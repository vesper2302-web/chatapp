"""把「说完了」提醒到手机。标准 Web Push：VAPID 签名，内容用 aes128gcm 加密，推送服务看不到正文。"""
import asyncio
import base64
import json
import logging
import os
import re
import struct
import time
import urllib.parse

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from . import config
from .net import BROKEN
from .util import Oops, now

log = logging.getLogger("push")


def b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64u(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def point(pub):
    return pub.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def hkdf(salt, ikm, info, n):
    return HKDF(hashes.SHA256(), n, salt, info).derive(ikm)


def encrypt(data, p256dh, auth, mine=None, salt=None):
    """RFC 8291 + RFC 8188，一条记录装完。"""
    ua, auth = unb64u(p256dh), unb64u(auth)
    mine, salt = mine or ec.generate_private_key(ec.SECP256R1()), salt or os.urandom(16)
    here = point(mine.public_key())
    shared = mine.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua))
    ikm = hkdf(auth, shared, b"WebPush: info\0" + ua + here, 32)
    key, nonce = hkdf(salt, ikm, b"Content-Encoding: aes128gcm\0", 16), hkdf(salt, ikm, b"Content-Encoding: nonce\0", 12)
    return salt + struct.pack(">IB", 4096, len(here)) + here + AESGCM(key).encrypt(nonce, data + b"\2", None)


class Push:
    def __init__(self, app):
        self.app = app
        d = app.vault.get("vapid")
        if not d:
            k = ec.generate_private_key(ec.SECP256R1())
            d = b64u(k.private_numbers().private_value.to_bytes(32, "big"))
            app.vault.set("vapid", d)
        self.key = ec.derive_private_key(int.from_bytes(unb64u(d), "big"), ec.SECP256R1())
        self.public = b64u(point(self.key.public_key()))

    @property
    def subs(self):
        return json.loads(self.app.store.meta("push", "{}"))

    def _save(self, subs):
        self.app.store.set_meta("push", json.dumps(subs))

    def on(self, a, req):
        s, dev = a.get("sub") or {}, str(a.get("dev") or "")[:40]
        url, keys = str(s.get("endpoint") or ""), s.get("keys") or {}
        if urllib.parse.urlsplit(url).scheme != "https" and not config.DEV or not keys.get("p256dh") or not keys.get("auth"):
            raise Oops("这台设备没有给出提醒地址")
        base = str(a.get("base") or "")[:200]           # 这台设备用哪个地址打开曲水
        subs = {k: v for k, v in self.subs.items() if v.get("dev") != dev or not dev}
        subs[url] = {"p256dh": keys["p256dh"], "auth": keys["auth"], "dev": dev, "base": base if re.fullmatch(r"https?://[^/\s?#]+", base) else "", "at": now()}
        self._save(subs)
        return {}

    def off(self, a, req):
        dev, url = a.get("dev"), a.get("endpoint")
        self._save({k: v for k, v in self.subs.items() if k != url and (not dev or v.get("dev") != dev)})
        return {}

    def _token(self, url):
        u = urllib.parse.urlsplit(url)
        head = b64u(json.dumps({"typ": "JWT", "alg": "ES256"}).encode())
        body = b64u(json.dumps({"aud": f"{u.scheme}://{u.netloc}", "exp": int(time.time()) + 12 * 3600, "sub": "mailto:hub@example.com"}).encode())
        r, s = decode_dss_signature(self.key.sign(f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256())))
        return f"{head}.{body}.{b64u(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"

    async def send(self, title, body, conv, badge=None, skip=()):
        """发给所有登记过的设备。正开着这个聊天的设备不发。"""
        subs = {u: s for u, s in self.subs.items() if s.get("dev") not in skip}
        if not subs:
            return 0
        n = {"app_badge": str(badge)} if badge else {}

        def pack(s):
            """格式照 iOS 自己认的那种来。它只认完整的网址，角标在新旧系统里放的位置也不同。"""
            note = {"title": title, "body": body[:240], "navigate": s.get("base", "") + f"/#{conv}", "tag": conv, **n}
            return json.dumps({"web_push": 8030, "notification": note, **n}, ensure_ascii=False).encode()
        done = await asyncio.gather(*(self._one(u, s, pack(s)) for u, s in subs.items()))
        return sum(done)

    async def _one(self, url, s, data):
        import aiohttp
        try:
            async with self.app.net.s.post(url, data=encrypt(data, s["p256dh"], s["auth"]), timeout=aiohttp.ClientTimeout(total=20), headers={
                    "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", "TTL": "3600", "Urgency": "normal",
                    "Authorization": f"vapid t={self._token(url)}, k={self.public}"}) as r:
                if r.status in (404, 410):              # 设备已经不要了
                    self._save({k: v for k, v in self.subs.items() if k != url})
                elif r.status >= 400:
                    log.info("提醒没送到：%s %s", r.status, (await r.text())[:200])
                return r.status < 300
        except (*BROKEN, ValueError) as e:
            log.info("提醒没送到：%r", e)
            return False
