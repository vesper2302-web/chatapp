"""OpenAI 兼容的 chat/completions。各家兼容接口、本机模型都走这里。"""
import json
import logging
import re

from ..net import Dead, Flaky, events, parse
from .base import Provider, Reply, data_url

log = logging.getLogger("compat")
THINK = re.compile(r"^\s*<think(?:ing)?>.*?(</think(?:ing)?>|\Z)\s*", re.S)


class Again(Exception):
    """记住了新情况，重新准备一遍再问。"""


def tidy_base(u):
    u = (u or "").strip().rstrip("/")
    u = re.sub(r"/(chat/completions|completions|models|responses)$", "", u)
    if u and "://" not in u:
        u = ("http://" if re.match(r"(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)", u) else "https://") + u
    return u


class Compat(Provider):
    room = 60_000
    max_bytes = 16 << 20
    max_images = 8

    @property
    def base(self):
        return tidy_base(self.way.get("base"))

    @property
    def sees(self):
        return self.way.get("sees", 1) and not self.app.memo.get(("blind", self.base, self.model))

    @property
    def head(self):
        return {"Authorization": f"Bearer {self.secret}"} if self.secret else {}

    # 列表里混着不是聊天用的模型；没选过时挑个像样的
    prefer = ("claude-opus", "claude-sonnet", "grok-", "kimi-k", "qwen-max", "qwen3", "glm-5", "glm-4", "doubao-seed", "openrouter/auto")
    OTHER = re.compile(r"embed|rerank|tts|asr|whisper|speech|audio|realtime|livetranslate|image|imagine|video|wan\d|ocr|moderation|guard|draw|cogview", re.I)

    def pick(self, models):
        chat = [m for m in models if not self.OTHER.search(m["id"])] or models
        return super().pick(chat) if chat else ""

    def ready(self):
        if not self.base:
            raise Dead("还没有接入。", "none")
        if not self.model:
            raise Dead("还没有选模型。", "model")

    async def models(self):
        """顺便认出地址要不要补 /v1。各家认钥匙的方式有些出入，在这里抹平。"""
        claude = "//api.anthropic.com" in self.base
        head = {"x-api-key": self.secret or "", "anthropic-version": "2023-06-01"} if claude else self.head
        for base in dict.fromkeys((self.base, self.base + "/v1")):
            st, hd, o = await self.net.json("GET", base + "/models" + ("?limit=1000" if claude else ""), headers=head)
            rows = o.get("data") if isinstance(o, dict) else o
            if st == 200 and isinstance(rows, list):
                if "//openrouter.ai" in base and self.secret:        # 它的列表谁都能看，钥匙要另外问
                    st, hd, o = await self.net.json("GET", base + "/key", headers=self.head)
                    if st in (401, 403):
                        raise self.fail(st, hd, o)
                self.way["base"] = base
                return [{"id": m["id"], "name": m.get("name") or m.get("display_name") or m["id"], **({"sees": 1 if "image" in m["input_modalities"] else 0} if m.get("input_modalities") else {})} for m in rows if m.get("id")][:200]
            if st in (401, 403) or st == 400 and self.fail(st, hd, o).code == "key":
                raise self.fail(st, hd, o)
        return []

    def url(self):
        return self.base + "/chat/completions"

    def extra(self):
        return {}

    def wire(self, ask):
        msgs = [{"role": "system", "content": ask.system}]
        for t in ask.turns:
            if t["role"] == "assistant":
                msgs.append({"role": "assistant", "content": "\n\n".join(p["text"] for p in t["parts"] if p["t"] == "text")})
                continue
            rich = any(p["t"] != "text" for p in t["parts"])
            if not rich:
                msgs.append({"role": "user", "content": "\n\n".join(p["text"] for p in t["parts"])})
                continue
            out = []
            for p in t["parts"]:
                if p["t"] == "text":
                    out.append({"type": "text", "text": p["text"]})
                elif p["t"] == "image":
                    out.append({"type": "image_url", "image_url": {"url": data_url(p["path"], p["mime"])}})
                elif p["t"] == "doc" and p.get("remote"):
                    out.append({"type": "file", "file_id": p["remote"]})
            msgs.append({"role": "user", "content": out})
        return {"model": self.model, "messages": msgs, "stream": True, **self.extra()}

    async def reply(self, ask):
        has_image = any(p["t"] == "image" for t in ask.turns for p in t["parts"])
        try:
            r = await self.post(self.url(), lambda: self.wire(ask), {**self.head, "Accept": "text/event-stream"})
        except Dead as e:
            if has_image and self.via == "compat" and e.code in ("bad", "model", "policy") and re.search(r"image|vision|multimodal|multi-modal|content.*(type|string)|图", e.detail, re.I):
                self.app.memo[("blind", self.base, self.model)] = 1
                log.info("%s 看不了图，改成文字描述", self.model)
                raise Again() from e
            raise
        text, why, model = "", None, None
        async with r:
            if "event-stream" not in r.headers.get("Content-Type", "event-stream"):
                o = parse(await r.read())
                m = ((o.get("choices") or [{}])[0].get("message") or {})
                text, why, model = m.get("content") or "", "stop", o.get("model")
            else:
                async for data in events(r, self.calm):
                    if data == "[DONE]":
                        why = why or "stop"
                        break
                    try:
                        o = json.loads(data)
                    except ValueError:
                        continue
                    if o.get("error"):
                        e = o["error"] if isinstance(o["error"], dict) else {"message": str(o["error"])}
                        raise self.fail(int(e["code"]) if str(e.get("code", "")).isdigit() else 500, {}, {"error": e})
                    model = o.get("model") or model
                    for c in o.get("choices") or []:
                        text += (c.get("delta") or {}).get("content") or ""
                        why = c.get("finish_reason") or why
        if why is None:
            raise Flaky("说到一半断了")
        text = THINK.sub("", text)
        if not text.strip():
            if why == "content_filter":
                raise Dead("说这个内容不方便回答。", "policy")
            raise Flaky("对方忙不过来" if why in ("insufficient_system_resource", "aborted") else "空的回答")
        return Reply(text, model or self.model)
