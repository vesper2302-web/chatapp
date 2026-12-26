"""供应商的共同部分。"""
import asyncio
import base64
import json

from ..net import BROKEN, Dead, Flaky, parse, reason, retry_after


class Reply:
    def __init__(self, text, model=None, note=None):
        self.text, self.model, self.note = text, model, note


class Provider:
    room = 320_000          # 上下文留给文字的字数
    max_bytes = 36 << 20    # 一次请求里附件的总大小
    max_images = 36
    sees = True             # 能看图
    films = False           # 能看视频

    def __init__(self, app, ai):
        self.app, self.ai, self.net = app, ai, app.net
        self.via = ai["via"]
        self.way = (ai.get("ways") or {}).get(self.via) or {}
        self.model = self.way.get("model") or self.pick(self.way.get("models") or [])

    prefer = ()

    def pick(self, models):
        """没指定模型时用哪个：优先名单里排前面的，否则列表里第一个。"""
        ids = [m["id"] for m in models]
        for want in self.prefer:
            for i in ids:
                if i == want:
                    return i
        for want in self.prefer:
            for i in ids:
                if i.startswith(want):
                    return i
        return ids[0] if ids else (self.prefer[0] if self.prefer else "")

    @property
    def calm(self):
        """多久没动静算断线。想得深的时候，对方可以好几分钟不出声。"""
        return 600 if self.ai.get("think") == "deep" else 300

    draft = None            # 试一个还没存下的密钥

    @property
    def secret(self):
        return self.draft or self.app.vault.get(f"{self.ai['id']}.{self.via}")

    def ready(self):
        if not self.secret:
            raise Dead("还没有接入。", "none")
        if not self.model:
            raise Dead("还没有选模型。", "model")

    async def document(self, f, reader):
        """这个文件能不能原样给它。能就返回 {'path', 'mime'} 或 {'remote'}。"""
        return None

    async def models(self):
        raise NotImplementedError

    async def reply(self, ask):
        raise NotImplementedError

    # ---- 发请求
    async def post(self, url, make, headers):
        """make 在线程里拼出请求体，附件大的时候不卡住主循环。返回打开的响应。"""
        body = await asyncio.to_thread(lambda: json.dumps(make(), ensure_ascii=False).encode())
        try:
            r = await self.net.s.post(url, data=body, headers={"Content-Type": "application/json", **headers})
        except BROKEN as e:
            raise Flaky(reason(e)) from e
        if r.status != 200:
            try:
                o = parse(await asyncio.wait_for(r.read(), 20))
            except BROKEN:
                o = {}
            finally:
                r.release()
            raise self.fail(r.status, r.headers, o)
        return r

    def fail(self, status, headers, o):
        """把对方的错误翻成人话。"""
        from ..relay import TooLong
        e = o.get("error") if isinstance(o.get("error"), dict) else {}
        flat = o["error"] if isinstance(o.get("error"), str) else ""
        code, msg = str(e.get("code") or e.get("status") or e.get("type") or ""), str(e.get("message") or flat or o.get("detail") or o.get("message") or o.get("raw") or "")
        low, detail = (code + " " + msg).lower(), f"{status} {code} {msg}".strip()
        if status in (400, 413, 422) and any(k in low for k in ("context_length", "context length", "maximum context", "too many tokens", "token count", "input is too long", "exceeds the maximum number of tokens")):
            return TooLong(detail)
        if any(k in low for k in ("insufficient_quota", "insufficient balance", "credit_balance", "spend_limit", "usage_limit", "quota_exceeded", "exceeded your current quota", "payment_required")) or status == 402:
            return Dead("的额度用完了，先跳过了。", "quota", detail)
        if status == 401 or "api key not valid" in low or "invalid api key" in low or "api_key_invalid" in low or "incorrect api key" in low:
            return Dead("的密钥不对，或者已经失效。", "key", detail)
        if status == 403:
            return Dead("拒绝了这次请求，可能是地区或权限的限制。", "deny", detail)
        if status == 404 or "model_not_found" in low or ("model" in low and "not" in low and ("exist" in low or "found" in low or "support" in low)):
            return Dead("用不了现在选的模型，换一个试试。", "model", detail)
        if status in (408, 409, 425, 429, 499) or status >= 500:
            return Flaky(f"对方回了 {status}", retry_after(headers))
        if any(k in low for k in ("safety", "policy", "prohibited", "sensitive", "content_filter", "invalid_prompt", "risk")):
            return Dead("说这个内容不方便回答。", "policy", detail)
        return Dead("没有接受这次请求，先跳过了。", "bad", detail)


def b64(path):
    return base64.b64encode(path.read_bytes()).decode()


def data_url(path, mime):
    return f"data:{mime};base64,{b64(path)}"


def join_text(parts):
    return "\n\n".join(p["text"] for p in parts if p["t"] == "text")
