"""Gemini。以 Interactions 接口为主，不认时退回 generateContent。大文件和视频走 Files 接口。"""
import asyncio
import json
import logging
import re
import time

import aiohttp

from .. import config
from ..net import BROKEN, Dead, Flaky, events, parse, reason
from .base import Provider, Reply, b64, join_text
from .compat import Again
from .openai import MIME

log = logging.getLogger("gemini")
LEVEL = {"quick": "low", "deep": "high"}
SKIP = ("tts", "image", "embedding", "live", "audio", "robotics", "computer", "veo", "lyria", "aqa", "nano-banana", "omni", "learnlm", "transcribe")
INLINE = 14 << 20
CHUNK = 8 << 20


class Gemini(Provider):
    prefer = ("gemini-4-carbon", "gemini-4-neon", "gemini-helium", "gemini-4", "gemini-3.8-flash", "gemini-3")
    max_bytes = 400 << 20
    films = True

    @property
    def head(self):
        return {"x-goog-api-key": self.secret}

    async def models(self):
        st, hd, o = await self.net.json("GET", config.GEMINI + "/v1beta/models?pageSize=1000", headers=self.head)
        if st != 200:
            raise self.fail(st, hd, o)
        rows = []
        for m in o.get("models", []):
            id = m["name"].removeprefix("models/")
            if id.startswith("gemini") and "generateContent" in m.get("supportedGenerationMethods", ["generateContent"]) and not any(k in id for k in SKIP):
                v = re.search(r"gemini-(\d+(?:\.\d+)?)", id)
                rank = next((i for i, p in enumerate(self.prefer) if id == p), 99)
                rows.append((rank, -float(v[1]) if v else -99, "preview" in id, id, m.get("displayName") or id))
        return [{"id": r[3], "name": r[4]} for r in sorted(rows)][:40]

    async def document(self, f, r):
        ext = r.ext(f)
        return {"path": r.source(f), "mime": MIME[ext]} if ext in MIME and ext != "tsv" else None

    async def film(self, f, r, say):
        if f.get("yt") and not self.app.memo.get(("noyt", f["id"])):
            return {"uri": f"https://www.youtube.com/watch?v={f['yt']}"}
        path = await r.film(f, say)
        if not path:
            return None
        say("正在把视频交给 Gemini")
        uri, mime = await self.upload(f, path, r.video_mime(path), say, "正在把视频交给 Gemini")
        say("正在看原片")
        return {"uri": uri, "mime": mime}

    # ---- 上传
    async def upload(self, f, path, mime, say=None, word=""):
        """分段传，断了从断点接着传。对方保留 48 小时，期内不重复传。"""
        slot = "gem:" + path.name
        old = (f["_"].get("remote") or {}).get(slot)
        keep = lambda o, mime, **k: self.app.reader.remember(f, slot, {"uri": o["uri"], "name": o["name"], "mime": mime, "exp": time.time() + 47 * 3600, "key": self._mark(), **k})
        if old and old["exp"] > time.time() + 900 and old["key"] == self._mark():
            if not old.get("raw"):
                return old["uri"], old["mime"]
            o = {"uri": old["uri"], "name": old["name"], "mimeType": old["mime"]}
        else:
            o = await self._send(f, path, mime, say, word)
            keep(o, o.get("mimeType") or mime, raw=1)       # 传到了，还没处理好
        miss = 0
        for i in range(200):
            if o.get("state") == "ACTIVE":
                break
            if o.get("state") == "FAILED":
                raise Dead("处理不了这个视频文件。", "bad", json.dumps(o)[:200])
            await asyncio.sleep(min(5, 1 + i * .5))
            try:
                st, _, o2 = await self.net.json("GET", f"{config.GEMINI}/v1beta/{o['name']}", headers=self.head)
            except Flaky:
                miss += 1
                if miss > 4:
                    raise
                continue
            if st == 200:
                o, miss = o2, 0
            elif st in (403, 404):
                self.app.reader.forget_remote("gem:")
                raise Flaky("文件要重新交一次")
        mime = {"video/quicktime": "video/mov"}.get(o.get("mimeType"), o.get("mimeType")) or mime       # 上传接口和聊天接口对 mov 的叫法不一样
        keep(o, mime)
        return o["uri"], mime

    async def _send(self, f, path, mime, say, word):
        size = path.stat().st_size
        if size > 2 << 30:
            raise Dead("看不了超过 2 GB 的视频。", "big")
        try:
            async with self.net.s.post(config.GEMINI + "/upload/v1beta/files", headers={
                    **self.head, "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start",
                    "X-Goog-Upload-Header-Content-Length": str(size), "X-Goog-Upload-Header-Content-Type": mime},
                    json={"file": {"display_name": f["id"]}}) as r:
                if r.status != 200:
                    raise self.fail(r.status, r.headers, parse(await r.read()))
                url = r.headers["X-Goog-Upload-URL"]
        except BROKEN as e:
            raise Flaky(reason(e)) from e
        at, bad, o = 0, 0, None
        with open(path, "rb") as fh:
            while o is None:
                fh.seek(at)
                data = await asyncio.to_thread(fh.read, CHUNK)
                last = at + len(data) >= size
                try:
                    async with self.net.s.post(url, data=data, headers={"X-Goog-Upload-Offset": str(at), "X-Goog-Upload-Command": "upload, finalize" if last else "upload"}, timeout=aiohttp.ClientTimeout(total=300, sock_connect=20)) as r:
                        if r.status >= 400:
                            raise Flaky(f"上传回了 {r.status}")
                        body = await r.read()
                    at, bad = at + len(data), 0
                    if last:
                        o = parse(body).get("file") or {}
                    if say and size > CHUNK * 2:
                        say(f"{word} {min(99, at * 100 // size)}%")
                except (*BROKEN, Flaky) as e:
                    bad += 1
                    if bad > 5:
                        raise Flaky("上传断了") from e
                    await asyncio.sleep(bad)
                    at = await self._received(url, at)
        if not o.get("name") or not o.get("uri"):
            raise Flaky("上传完没有回执")
        return o

    async def _received(self, url, at):
        try:
            async with self.net.s.post(url, headers={"X-Goog-Upload-Command": "query"}) as r:
                return int(r.headers.get("X-Goog-Upload-Size-Received", at))
        except (*BROKEN, ValueError):
            return at

    def _mark(self):
        import hashlib
        return hashlib.sha256(self.secret.encode()).hexdigest()[:12]

    async def forget(self, name):
        return (await self.net.json("DELETE", f"{config.GEMINI}/v1beta/{name}", headers=self.head))[0]

    # ---- 说话
    async def _place(self, ask):
        """小的附件随请求带上，大的先上传，换成地址。"""
        left = INLINE
        for t in ask.turns:
            for p in t["parts"]:
                if p["t"] in ("image", "doc") and "uri" not in p:
                    n = p["path"].stat().st_size
                    if n <= left:
                        left -= n
                    else:
                        p["uri"], p["mime"] = await self.upload(p["file"], p["path"], p["mime"])

    async def reply(self, ask):
        await self._place(ask)
        classic = self.app.memo.get(("gem", self.model)) == "classic"
        try:
            return await (self._classic(ask) if classic else self._interact(ask))
        except Dead as e:
            if classic or e.code not in ("bad", "model"):
                raise
            try:
                out = await self._classic(ask)
            except (Dead, Flaky):
                tube = [p["file"]["id"] for t in ask.turns for p in t["parts"] if p["t"] == "video" and "youtube.com" in p["uri"]]
                if tube:                                    # 链接它不收，就取下来当文件交给它
                    self.app.memo.update({("noyt", i): 1 for i in tube})
                    raise Again() from e
                raise e
            log.info("%s 改用 generateContent：%s", self.model, e.detail[:200])
            self.app.memo[("gem", self.model)] = "classic"
            return out

    async def _interact(self, ask):
        def make():
            steps = []
            for t in ask.turns:
                if t["role"] == "assistant":
                    steps.append({"type": "model_output", "content": [{"type": "text", "text": join_text(t["parts"])}]})
                    continue
                out = []
                for p in t["parts"]:
                    if p["t"] == "text":
                        out.append({"type": "text", "text": p["text"]})
                        continue
                    c = {"type": {"image": "image", "doc": "document", "video": "video"}[p["t"]]}
                    if p.get("mime"):
                        c["mime_type"] = p["mime"]
                    if "uri" in p:
                        c["uri"] = p["uri"]
                    else:
                        c["data"] = b64(p["path"])
                    out.append(c)
                steps.append({"type": "user_input", "content": out})
            body = {"model": self.model, "system_instruction": ask.system, "input": steps, "store": False, "stream": True}
            if e := LEVEL.get(self.ai.get("think")):
                body["generation_config"] = {"thinking_level": e}
            return body
        r = await self.post(config.GEMINI + "/v1beta/interactions?alt=sse", make, {**self.head, "Api-Revision": "2026-05-20", "Accept": "text/event-stream"})
        kinds, got, end = {}, {}, None
        async with r:
            async for data in events(r, self.calm):
                if data == "[DONE]":
                    break
                try:
                    o = json.loads(data)
                except ValueError:
                    continue
                t, i = o.get("event_type"), o.get("index", 0)
                if t == "step.start":
                    kinds[i] = (o.get("step") or {}).get("type")
                elif t == "step.delta":
                    d = o.get("delta") or {}
                    if d.get("type") == "text" and kinds.get(i, "model_output") == "model_output":
                        got[i] = got.get(i, "") + d.get("text", "")
                elif t == "interaction.completed":
                    end = o.get("interaction") or {}
                elif t == "error":
                    e = o.get("error") or {}
                    raise self.fail(STATUS.get(str(e.get("code")), 500), {}, {"error": e})
        if end is None:
            raise Flaky("说到一半断了")
        steps = [c.get("text", "") for s in end.get("steps") or [] if s.get("type") == "model_output" for c in s.get("content") or [] if c.get("type") == "text"]
        text = "".join(steps) or "".join(got[i] for i in sorted(got))
        if not text:
            e = (end.get("errors") or [{}])[0]
            if e:
                raise self.fail(STATUS.get(str(e.get("code")).rsplit("/", 1)[-1], 400), {}, {"error": e})
            raise Flaky("空的回答")
        return Reply(text, end.get("model") or self.model)

    async def _classic(self, ask):
        def make():
            rows = []
            for t in ask.turns:
                parts = []
                for p in t["parts"]:
                    if p["t"] == "text":
                        parts.append({"text": p["text"]})
                    elif "uri" in p:
                        parts.append({"fileData": {"fileUri": p["uri"], **({"mimeType": p["mime"]} if p.get("mime") else {})}})
                    else:
                        parts.append({"inlineData": {"mimeType": p["mime"], "data": b64(p["path"])}})
                rows.append({"role": "model" if t["role"] == "assistant" else "user", "parts": parts})
            body = {"systemInstruction": {"parts": [{"text": ask.system}]}, "contents": rows}
            if e := LEVEL.get(self.ai.get("think")):
                body["generationConfig"] = {"thinkingConfig": {"thinkingLevel": e.upper()}}
            return body
        r = await self.post(f"{config.GEMINI}/v1beta/models/{self.model}:streamGenerateContent?alt=sse", make, self.head)
        text, why, seen = "", None, False
        async with r:
            async for data in events(r, self.calm):
                try:
                    o = json.loads(data)
                except ValueError:
                    continue
                if o.get("error"):
                    raise self.fail(int(o["error"].get("code") or 500), {}, o)
                if (o.get("promptFeedback") or {}).get("blockReason"):
                    raise Dead("说这个内容不方便回答。", "policy", o["promptFeedback"]["blockReason"])
                for c in o.get("candidates") or []:
                    seen = True
                    text += "".join(p.get("text", "") for p in (c.get("content") or {}).get("parts") or [] if not p.get("thought"))
                    why = c.get("finishReason") or why
        if not text and why in ("SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "RECITATION", "SPII"):
            raise Dead("说这个内容不方便回答。", "policy", why)
        if not seen or why is None:
            raise Flaky("说到一半断了")
        return Reply(text, self.model)

    def fail(self, status, headers, o):
        e = o.get("error") if isinstance(o.get("error"), dict) else {}
        if status == 429 and str(e.get("code")) != "quota_exceeded":
            wait = next((d.get("retryDelay") for d in e.get("details") or [] if isinstance(d, dict) and d.get("retryDelay")), None)
            f = Flaky("问得太快了", float(str(wait).rstrip("s")) if wait else None)
            f.last = Dead("的额度这会儿用完了，先跳过了。", "quota", str(e.get("message"))[:300])
            return f
        if "file" in str(e.get("message", "")).lower() and status in (403, 404):
            self.app.reader.forget_remote("gem:")
            return Flaky("文件要重新交一次")
        return super().fail(status, headers, o)


STATUS = {"invalid_request": 400, "failed_precondition": 400, "parameter_unknown": 400, "authentication": 401, "payment_required": 402, "permission_denied": 403,
          "not_found": 404, "model_not_found": 404, "aborted": 409, "rate_limit_exceeded": 429, "quota_exceeded": 429, "too_many_requests": 429,
          "cancelled": 499, "api_error": 500, "service_unavailable": 503, "deadline_exceeded": 504}
