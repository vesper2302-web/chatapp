"""DeepSeek 官方接口。flash 能看图、能读文档；pro 只收文字。"""
import logging
import time

import aiohttp

from .. import config
from ..net import BROKEN, Dead, Flaky, parse, reason
from .base import Provider
from .compat import Compat

log = logging.getLogger("deepseek")


class DeepSeek(Compat):
    prefer = ("deepseek-flash", "deepseek-v4-pro")
    room = 320_000
    max_bytes = 32 << 20
    max_images = 36

    @property
    def base(self):
        return config.DEEPSEEK

    @property
    def sees(self):
        m = next((m for m in self.way.get("models") or [] if m["id"] == self.model), {})
        return bool(m["sees"]) if "sees" in m else "pro" not in self.model

    def ready(self):
        Provider.ready(self)

    def extra(self):
        t = self.ai.get("think")
        return {"thinking": {"type": "disabled"}} if t == "quick" else {"thinking": {"type": "enabled"}, "reasoning_effort": "max"} if t == "deep" else {}

    async def document(self, f, r):
        """PDF、Word、PPT 交给它的文档解析，图也会按位置带上。"""
        if f["kind"] not in ("pdf", "word", "ppt") or not self.sees:
            return None
        ext, path = r.ext(f), r.source(f)
        if ext not in ("pdf", "doc", "docx", "ppt", "pptx") or path.stat().st_size > 95 << 20 or (f.get("pages") or 0) > 1000:
            return None
        mark = __import__("hashlib").sha256(self.secret.encode()).hexdigest()[:12]
        old = (f["_"].get("remote") or {}).get("ds")
        if old and old["key"] == mark and old["exp"] > time.time() + 900:
            return {"remote": old["id"]}
        form = aiohttp.FormData()
        form.add_field("purpose", "rich_layout_recognition")          # 必须排在文件前面
        form.add_field("expires_after[anchor]", "created_at")
        form.add_field("expires_after[seconds]", str(30 * 86400))
        with open(path, "rb") as fh:
            form.add_field("file", fh, filename=f"{f['id']}.{ext}", content_type="application/octet-stream")
            try:
                async with self.net.s.post(self.base + "/files", data=form, headers=self.head, timeout=aiohttp.ClientTimeout(total=280)) as resp:
                    st, o = resp.status, parse(await resp.read())
            except BROKEN as e:
                raise Flaky(reason(e)) from e
        if st in (200, 201) and o.get("id"):
            r.remember(f, "ds", {"id": o["id"], "key": mark, "exp": time.time() + 30 * 86400})
            return {"remote": o["id"]}
        e = self.fail(st, {}, o)
        if isinstance(e, Dead) and e.code in ("key", "quota"):
            raise e
        log.info("文档解析没成（%s），改用本机提取的文字", getattr(e, "detail", "") or getattr(e, "text", ""))
        return None

    async def forget(self, id):
        return (await self.net.json("DELETE", f"{self.base}/files/{id}", headers=self.head))[0]
