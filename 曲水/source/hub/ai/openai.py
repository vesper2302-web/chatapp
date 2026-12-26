"""OpenAI Responses 接口。用 API Key，或者用 ChatGPT 订阅登录后的额度。"""
import json

from .. import config
from ..net import Dead, Flaky, events, retry_after
from .base import Provider, Reply, data_url, join_text

MIME = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "doc": "application/msword",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "ppt": "application/vnd.ms-powerpoint",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xls": "application/vnd.ms-excel",
    "csv": "text/csv", "tsv": "text/tab-separated-values", "rtf": "application/rtf", "odt": "application/vnd.oasis.opendocument.text",
    "ods": "application/vnd.oasis.opendocument.spreadsheet", "odp": "application/vnd.oasis.opendocument.presentation",
}
EFFORT = {"quick": "low", "deep": "high"}
SKIP = ("audio", "realtime", "image", "tts", "transcribe", "embedding", "moderation", "whisper", "dall-e", "sora", "codex", "search", "instruct", "babbage", "davinci", "computer-use", "live")


class OpenAI(Provider):
    prefer = ("gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6", "gpt-5")
    max_bytes = 36 << 20

    def ready(self):
        if self.via == "plan":
            if not self.app.chatgpt.signed(self.ai["id"]):
                raise Dead("还没有接入。", "none")
            if not self.model:
                raise Dead("还没有选模型。", "model")
        else:
            super().ready()

    async def auth(self):
        tok = await self.app.chatgpt.token(self.ai["id"]) if self.via == "plan" else self.secret
        return {"Authorization": f"Bearer {tok}"}

    async def models(self):
        st, hd, o = await self.net.json("GET", config.OPENAI + "/v1/models", headers=await self.auth())
        if st != 200:
            raise self.fail(st, hd, o)
        if self.via == "plan" or "models" in o:
            return [{"id": m["slug"], "name": m.get("display_name") or m["slug"]} for m in o.get("models", []) if m.get("visibility", "list") == "list"]
        rows = [m for m in o.get("data", []) if m["id"].startswith(("gpt-", "o", "chatgpt")) and not any(k in m["id"] for k in SKIP) and not m.get("shutdown_date")]
        rows.sort(key=lambda m: (-(m.get("created") or 0), m["id"]))
        # 带日期的快照和正式名并存时，只留正式名
        ids = {m["id"] for m in rows}
        return [{"id": m["id"], "name": m["id"]} for m in rows if not any(m["id"].startswith(i + "-20") for i in ids)][:40]

    async def document(self, f, r):
        path, ext = r.source(f), r.ext(f)
        if f["kind"] in ("word", "ppt") and (f.get("pics") or ext in ("doc", "ppt")):
            # 它读 Word 和 PPT 只看文字，带图的先转成 PDF，图才不会漏
            if pdf := await r.pdf(f):
                return {"path": pdf, "mime": MIME["pdf"], "name": (f.get("name") or "文件").rsplit(".", 1)[0] + ".pdf"}
        return {"path": path, "mime": MIME[ext]} if ext in MIME else None

    def wire(self, ask):
        items = []
        for t in ask.turns:
            if t["role"] == "assistant":
                items.append({"role": "assistant", "content": join_text(t["parts"])})
                continue
            out = []
            for p in t["parts"]:
                if p["t"] == "text":
                    out.append({"type": "input_text", "text": p["text"]})
                elif p["t"] == "image":
                    out.append({"type": "input_image", "image_url": data_url(p["path"], p["mime"]), "detail": "auto"})
                elif p["t"] == "doc":
                    out.append({"type": "input_file", "filename": p["name"], "file_data": data_url(p["path"], p["mime"])})
            items.append({"role": "user", "content": out})
        body = {"model": self.model, "instructions": ask.system, "input": items, "store": False, "stream": True}
        if e := EFFORT.get(self.ai.get("think")):
            body["reasoning"] = {"effort": e}
        return body

    def fail(self, status, headers, o):
        e = o.get("error") if isinstance(o.get("error"), dict) else {}
        code = str(e.get("code") or "")
        detail = f"{status} {code} {e.get('message') or o.get('detail') or ''}".strip()
        if self.via == "plan":
            if code == "subscription_sharing_usage_limit_exceeded":
                return Dead("的订阅额度这会儿用完了，先跳过了。", "quota", detail)
            if code in ("subscription_sharing_user_not_eligible", "chatpass_v2_scope_not_authorized", "chatpass_v2_invalid_authorization_context"):
                return Dead("这个账号不能在这里用订阅额度，换成 API Key 就行。", "login", detail)
            if status == 401 or code == "subscription_sharing_invalid_user":
                return Dead("的登录过期了，要重新登录一次。", "login", detail)
            if status == 503 or code in ("subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable"):
                return Flaky("订阅服务暂时不可用", retry_after(headers))
        if code in ("slow_down", "rate_limit_exceeded", "server_is_overloaded"):
            return Flaky("对方忙不过来", retry_after(headers))
        return super().fail(status, headers, o)

    async def reply(self, ask):
        for again in (True, False):
            try:
                r = await self.post(config.OPENAI + "/v1/responses", lambda: self.wire(ask), {**await self.auth(), "Accept": "text/event-stream"})
                break
            except Dead as e:
                if again and self.via == "plan" and e.code == "login" and e.detail.startswith("401"):
                    await self.app.chatgpt.token(self.ai["id"], force=True)
                    continue
                raise
        parts, final = {}, None
        async with r:
            async for data in events(r, self.calm):
                try:
                    o = json.loads(data)
                except ValueError:
                    continue
                t, k = o.get("type"), (o.get("output_index", 0), o.get("content_index", 0))
                if t == "response.output_text.delta":
                    parts[k] = parts.get(k, "") + o.get("delta", "")
                elif t == "response.output_text.done":
                    parts[k] = o.get("text", parts.get(k, ""))
                elif t in ("response.refusal.delta", "response.refusal.done"):
                    parts[k] = o.get("refusal") or parts.get(k, "") + o.get("delta", "")
                elif t in ("response.completed", "response.incomplete"):
                    final = o.get("response") or {}
                    break
                elif t in ("response.failed", "error"):
                    e = (o.get("response") or {}).get("error") or o.get("error") or o
                    code = str(e.get("code") or "")
                    status = {"rate_limit_exceeded": 429, "server_error": 500, "subscription_sharing_usage_limit_exceeded": 429, "subscription_sharing_usage_unavailable": 503}.get(code, 500 if "server" in code or not code else 400)
                    raise self.fail(status, {}, {"error": e})
        if final is None:
            raise Flaky("说到一半断了")
        text = spoken(final) or "\n\n".join(v for _, v in sorted(parts.items()) if v)
        if final.get("status") == "incomplete" and not text:
            if (final.get("incomplete_details") or {}).get("reason") == "content_filter":
                raise Dead("说这个内容不方便回答。", "policy")
            raise Flaky("没有说完")
        return Reply(text, final.get("model") or self.model)


def spoken(resp):
    """最终回答。有的模型先给一段过程说明，只取正式的那段。"""
    msgs = [i for i in resp.get("output") or [] if i.get("type") == "message"]
    last = [i for i in msgs if i.get("phase") == "final_answer"] or msgs
    return "\n\n".join(c.get("text") or c.get("refusal") or "" for i in last for c in i.get("content") or [] if c.get("type") in ("output_text", "refusal")).strip()
