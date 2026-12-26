"""对外的网络。跟随 Windows 的系统代理，每次请求现读，开关代理不用重启。"""
import asyncio
import json
import socket
import ssl

import aiohttp

AGENT = "qushui/1.0"


class Flaky(Exception):
    """一时的波动，值得再试。after 是对方建议的等待秒数。"""

    def __init__(self, text="网络不通", after=None):
        super().__init__(text)
        self.text, self.after = text, after


class Dead(Exception):
    """再试也没用，要告诉人怎么办。"""

    def __init__(self, text, code="failed", detail=""):
        super().__init__(text)
        self.text, self.code, self.detail = text, code, detail


BROKEN = (aiohttp.ClientError, asyncio.TimeoutError, ConnectionError, OSError, ssl.SSLError)


def _sock(info):
    """闲着半分钟就探一下对方还在不在。对方在想、没有出声时，靠它分辨是不是断了。"""
    s = socket.socket(*info[:3])
    s.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    for k, v in ((socket.TCP_KEEPIDLE, 30), (socket.TCP_KEEPINTVL, 10), (socket.TCP_KEEPCNT, 4)):
        s.setsockopt(socket.IPPROTO_TCP, k, v)
    return s


class Net:
    def __init__(self):
        self._s = None

    def _ssl(self):
        ctx = ssl.create_default_context()
        try:
            import certifi
            ctx.load_verify_locations(certifi.where())
        except Exception:
            pass
        return ctx

    @property
    def s(self):
        if self._s is None or self._s.closed:
            self._s = aiohttp.ClientSession(
                trust_env=True, headers={"User-Agent": AGENT},
                timeout=aiohttp.ClientTimeout(total=None, connect=25, sock_connect=20, sock_read=900),
                connector=aiohttp.TCPConnector(limit=0, ttl_dns_cache=60, keepalive_timeout=30, ssl=self._ssl(), socket_factory=_sock))
        return self._s

    async def json(self, method, url, *, timeout=40, **kw):
        """返回 (状态码, 头, 解析后的内容)。连不上抛 Flaky。"""
        try:
            async with self.s.request(method, url, timeout=aiohttp.ClientTimeout(total=timeout, sock_connect=20), **kw) as r:
                raw = await r.read()
                return r.status, r.headers, parse(raw)
        except BROKEN as e:
            raise Flaky(reason(e)) from e

    async def close(self):
        if self._s and not self._s.closed:
            await self._s.close()


def parse(raw):
    try:
        return json.loads(raw)
    except Exception:
        return {"raw": raw[:2000].decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)[:2000]}


def reason(e):
    if isinstance(e, asyncio.TimeoutError):
        return "对方很久没有回应"
    if isinstance(e, (aiohttp.ClientProxyConnectionError, aiohttp.ClientHttpProxyError)):
        return "系统代理连不上"
    if isinstance(e, aiohttp.ClientConnectorCertificateError):
        return "证书不对"
    return "网络不通"


def retry_after(headers):
    for k, div in (("Retry-After-Ms", 1000), ("Retry-After", 1)):
        try:
            return min(120.0, float(headers.get(k)) / div)
        except (TypeError, ValueError):
            pass
    return None


async def events(resp, stall=300):
    """读服务端推送事件，逐条给出 data。太久没动静当作断线。"""
    buf, data, wait = b"", [], max(420, stall)
    it = resp.content.iter_any().__aiter__()
    while True:
        try:
            chunk = await asyncio.wait_for(it.__anext__(), wait)
        except StopAsyncIteration:
            break
        except BROKEN as e:
            raise Flaky(reason(e)) from e
        buf += chunk
        if b"\n" not in chunk and b"\r" not in chunk:
            continue
        *lines, buf = buf.replace(b"\r\n", b"\n").replace(b"\r", b"\n").split(b"\n")
        for ln in lines:
            if not ln:
                if data:
                    yield b"\n".join(data).decode("utf-8", "replace")
                    data = []
            elif ln.startswith(b"data:"):
                data.append(ln[5:].removeprefix(b" "))
                wait = stall
    if buf.startswith(b"data:"):
        data.append(buf[5:].removeprefix(b" "))
    if data:
        yield b"\n".join(data).decode("utf-8", "replace")
