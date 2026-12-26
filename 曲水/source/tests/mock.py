"""模拟三家的接口。按官方文档校验请求，不合规矩就回 400，这样格式写错能立刻发现。

    python tests/mock.py [端口]
/ctl  调整行为：{"who":"gpt","fail":[503,"cut"],"delay":0.2,"say":"..."}
/log  看收到过什么
"""
import asyncio
import base64
import hashlib
import json
import re
import sys
import time
import urllib.parse

from aiohttp import web

BAN = {"background", "conversation", "max_output_tokens", "max_tool_calls", "metadata", "moderation", "multi_agent", "prompt", "prompt_cache_retention", "safety_identifier", "temperature", "top_logprobs", "top_p", "truncation", "user", "previous_response_id"}
LOG, CTL, FILES, CODES, TOK = [], {}, {}, {}, {"n": 0, "refresh": None, "access": set()}
PUSHED = []
KEY = {}


def b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def rsa():
    from cryptography.hazmat.primitives.asymmetric import rsa as R
    if not KEY:
        KEY["k"] = R.generate_private_key(65537, 2048)
    return KEY["k"]


def jwt(claims):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding
    h, b = b64u(json.dumps({"alg": "RS256", "kid": "k1"}).encode()), b64u(json.dumps(claims).encode())
    return f"{h}.{b}.{b64u(rsa().sign(f'{h}.{b}'.encode(), padding.PKCS1v15(), hashes.SHA256()))}"


def err(status, code, msg, **head):
    return web.json_response({"error": {"code": code, "message": msg}}, status=status, headers=head)


class Bad(Exception):
    pass


def need(ok, why):
    if not ok:
        raise Bad(why)


def media(url, kinds):
    m = re.fullmatch(r"data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)", url, re.S)
    need(m and m[1].startswith(kinds), "bad data url " + url[:60])
    raw = base64.b64decode(m[2])
    if m[1] == "image/jpeg":
        need(raw[:2] == b"\xff\xd8", "not jpeg")
    if m[1] == "image/png":
        need(raw[:4] == b"\x89PNG", "not png")
    if m[1] == "application/pdf":
        need(raw[:4] == b"%PDF", "not pdf")
    if "openxml" in m[1]:
        need(raw[:2] == b"PK", "not ooxml")
    return m[1], len(raw)


async def stage(who, text):
    """按 /ctl 的安排：先失败几次，等一会儿，再说话。"""
    c = CTL.setdefault(who, {})
    step = (c.get("fail") or [None]).pop(0) if c.get("fail") else None
    await asyncio.sleep(c.get("delay", 0))
    return step, answer(who, text, c)


def answer(who, text, c):
    if "请只回复两个字" in text:
        return "在的"
    if "视频记录员" in text or "你在替一场群聊看一段视频" in text:
        return NOTES
    if "描述清楚" in text:
        return "一张示意图：左边是蓝色方块，右边写着 42。"
    if "你给聊天起标题" in text or text.startswith("提问："):
        return "成都三天怎么玩"
    if c.get("say"):
        return c["say"]
    from bank import reply
    return reply(who, text)


NOTES = """## 概要
这段视频在讲一只杯子怎样顺着水走。画面平静，讲解人把规则说了两遍，结论是：停在谁面前，谁就开口。

## 时间线
[0:01] 开场，水面和标题。◆
[0:03] 画面里出现数字 42，讲解人说这是席位数。◆
[0:05] 杯子停下，第一个人开始说话。◆

## 原话
“停在谁面前，谁就开口。” [0:05]"""


# ---- OpenAI ------------------------------------------------------------
def oa_auth(req):
    t = req.headers.get("Authorization", "").removeprefix("Bearer ")
    if t in TOK["access"]:
        return "plan"
    if t == "sk-test-openai":
        return "key"
    return None


async def oa_models(req):
    who = oa_auth(req)
    if not who:
        return err(401, "invalid_api_key", "Incorrect API key provided")
    if who == "plan":
        return web.json_response({"models": [{"slug": "gpt-6.3-astra", "display_name": "GPT-6.3 Astra", "visibility": "list"}, {"slug": "gpt-6-luna", "display_name": "GPT-6 Luna", "visibility": "list"}, {"slug": "hidden", "display_name": "x", "visibility": "hide"}]})
    return web.json_response({"object": "list", "data": [{"id": i, "object": "model", "created": n, "owned_by": "openai"} for i, n in (("gpt-6-luna", 5), ("gpt-6.3-astra", 9), ("gpt-6.3-astra-2026-11-01", 9), ("text-embedding-3-small", 1), ("gpt-6-realtime", 8), ("whisper-1", 1))]})


async def sse(req, rows, cut=False, named=True, gap=0):
    r = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
    await r.prepare(req)
    for i, o in enumerate(rows):
        if cut and i == len(rows) // 2:
            req.transport.abort()
            return r
        if gap:
            await asyncio.sleep(gap)
        if isinstance(o, str):
            await r.write(o.encode() + b"\n\n")
        else:
            name = o.get("type") or o.get("event_type")
            await r.write((f"event: {name}\n" if named and name else "").encode() + b"data: " + json.dumps(o, ensure_ascii=False).encode() + b"\n\n")
    return r


def chunks(t, n=17):
    return [t[i:i + n] for i in range(0, len(t), n)]


async def oa_responses(req):
    who, b = oa_auth(req), await req.json()
    if not who:
        return err(401, "invalid_api_key", "Incorrect API key provided") if req.headers.get("Authorization", "").startswith("Bearer sk-") else web.json_response({"detail": "Unauthorized"}, status=401)
    seen = []
    try:
        need(b.get("store") is False and b.get("stream") is True, "store/stream")
        need(not (BAN & set(b)), f"unsupported: {BAN & set(b)}")
        need(set(b) <= {"model", "instructions", "input", "store", "stream", "reasoning"}, f"unknown {set(b)}")
        need(b["model"] in ("gpt-6.3-astra", "gpt-6-luna"), "model_not_found")
        need(b.get("reasoning", {}).get("effort", "low") in ("none", "minimal", "low", "medium", "high", "xhigh", "max"), "effort")
        for it in b["input"]:
            need(it["role"] in ("user", "assistant"), "role")
            if it["role"] == "assistant":
                need(isinstance(it["content"], str) and it["content"], "assistant content")
                seen.append(("assistant", it["content"]))
                continue
            for c in it["content"]:
                if c["type"] == "input_text":
                    need(c["text"], "empty text")
                    seen.append(("user", c["text"]))
                elif c["type"] == "input_image":
                    seen.append(("image", *media(c["image_url"], "image/")))
                elif c["type"] == "input_file":
                    need(c["filename"], "filename")
                    seen.append(("file", c["filename"], *media(c["file_data"], ("application/", "text/"))))
                else:
                    raise Bad(c["type"])
    except (Bad, KeyError, TypeError) as e:
        LOG.append({"who": "gpt", "bad": repr(e)})
        return err(400, "invalid_request_error", repr(e))
    LOG.append({"who": "gpt", "auth": who, "system": b["instructions"], "seen": seen, "effort": b.get("reasoning")})
    step, text = await stage("gpt", b["instructions"] + "\n" + "\n".join(str(s[1]) for s in seen if s[0] == "user"))
    if isinstance(step, int):
        return err(step, {429: "rate_limit_exceeded", 402: "x"}.get(step, "server_error"), "mock")
    if isinstance(step, dict):
        return web.json_response(step["body"], status=step["status"])
    rows = [{"type": "response.created", "response": {"id": "r1"}}, *({"type": "response.output_text.delta", "output_index": 1, "content_index": 0, "delta": c} for c in chunks(text)),
            {"type": "response.output_text.done", "output_index": 1, "content_index": 0, "text": text},
            {"type": "response.completed", "response": {"id": "r1", "status": "completed", "model": b["model"], "output": [
                {"type": "reasoning", "summary": []}, {"type": "message", "role": "assistant", "phase": "commentary", "content": [{"type": "output_text", "text": "先看看题目"}]},
                {"type": "message", "role": "assistant", "phase": "final_answer", "content": [{"type": "output_text", "text": text}]}]}}]
    return await sse(req, rows, cut=step == "cut")


# ---- ChatGPT 登录 ------------------------------------------------------
async def authorize(req):
    q = req.query
    LOG.append({"who": "auth", "q": dict(q)})
    try:
        need(q["response_type"] == "code" and q["code_challenge_method"] == "S256" and q["resource"] == "https://api.openai.com/v1", "params")
        need(re.fullmatch(r"http://127\.0\.0\.1:\d+/auth/callback", q["redirect_uri"]), "redirect")
        need(re.fullmatch(r"urn:uuid:[0-9a-f-]{36}", q["ext_agent_host_id"]), "host id")
        need(set(q["scope"].split()) == {"openid", "profile", "email", "offline_access", "resource.invoke", "chatgpt.tokens.use.direct"}, "scope")
        need((q["client_id"] == "dynamic_agent_client") == ("agent_name_hint" in q), "hint")
    except (Bad, KeyError) as e:
        return web.Response(text=f"bad authorize: {e!r}", status=400)
    if CTL.get("auth", {}).get("deny"):
        return web.HTTPFound(q["redirect_uri"] + "?" + urllib.parse.urlencode({"error": "access_denied", "state": q["state"]}))
    client = "oaiapp_123" if q["client_id"] == "dynamic_agent_client" else q["client_id"]
    code = "code" + str(len(CODES))
    CODES[code] = {"client": client, "challenge": q["code_challenge"], "redirect": q["redirect_uri"], "nonce": q["nonce"]}
    return web.HTTPFound(q["redirect_uri"] + "?" + urllib.parse.urlencode({"code": code, "state": q["state"], "client_id": client, "scope": q["scope"]}))


async def token(req):
    f = await req.post()
    LOG.append({"who": "token", "grant": f.get("grant_type")})
    if f.get("client_id") != "oaiapp_123" or f.get("resource") != "https://api.openai.com/v1" or "client_secret" in f:
        return web.json_response({"error": "invalid_client"}, status=400)
    if CTL.get("auth", {}).get("block"):
        return web.Response(status=403, text="<html>blocked</html>", content_type="text/html")
    scope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
    idt = None
    if f["grant_type"] == "authorization_code":
        c = CODES.pop(f["code"], None)
        if not c or c["redirect"] != f["redirect_uri"] or b64u(hashlib.sha256(f["code_verifier"].encode()).digest()) != c["challenge"]:
            return web.json_response({"error": "invalid_grant"}, status=400)
        idt = jwt({"iss": "https://auth.openai.com", "aud": "oaiapp_123", "exp": time.time() + 600, "nonce": c["nonce"], "sub": "u1", "email": "someone@example.com"})
    else:
        if f["refresh_token"] != TOK["refresh"]:
            return web.json_response({"error": {"code": "refresh_token_reused"}}, status=401)
        TOK["access"].clear()
    TOK["n"] += 1
    TOK["refresh"] = f"rt{TOK['n']}"
    TOK["access"].add(f"at{TOK['n']}")
    n = TOK["n"]
    await asyncio.sleep(CTL.get("auth", {}).get("slow", 0))         # 旧的已经作废，新的还在路上
    assert n == TOK["n"]
    return web.json_response({"access_token": f"at{TOK['n']}", "refresh_token": TOK["refresh"], "id_token": idt or jwt({"iss": "https://auth.openai.com", "aud": "oaiapp_123", "exp": time.time() + 600}), "token_type": "Bearer",
                              "expires_in": CTL.get("auth", {}).get("ttl", 3600), "scope": scope, "earliest_refresh_at": time.time() + 3000})


async def revoke(req):
    f = await req.post()
    LOG.append({"who": "revoke", "ok": f.get("token") == TOK["refresh"]})
    TOK["refresh"] = None
    TOK["access"].clear()
    return web.Response()


async def jwks(req):
    n = rsa().public_key().public_numbers()
    return web.json_response({"keys": [{"kid": "k1", "kty": "RSA", "alg": "RS256", "n": b64u(n.n.to_bytes(256, "big")), "e": b64u(n.e.to_bytes(3, "big"))}]})


# ---- Gemini ------------------------------------------------------------
def gm_ok(req):
    return req.headers.get("x-goog-api-key") == "AIza-test"


async def gm_models(req):
    if not gm_ok(req):
        return err(400, "invalid_request", "API key not valid. Please pass a valid API key.")
    return web.json_response({"models": [{"name": f"models/{i}", "displayName": d, "supportedGenerationMethods": m} for i, d, m in (
        ("gemini-3.8-flash", "Gemini 3.8 Flash", ["generateContent"]), ("gemini-4-carbon", "Gemini 4 Carbon", ["generateContent"]), ("gemini-4-neon", "Gemini 4 Neon", ["generateContent"]),
        ("gemini-embedding-001", "Embedding", ["embedContent"]), ("gemini-4-flash-tts", "TTS", ["generateContent"]))]})


def gm_media(c):
    if "uri" in c:
        if c["uri"].startswith("https://www.youtube.com/watch?v="):
            need(not CTL.get("gem", {}).get("noyt"), "cannot fetch youtube video")
            return (c["uri"],)
        f = FILES.get(c["uri"].rsplit("/", 1)[-1])
        need(f and f["state"] == "ACTIVE", "file not active")
        need(f["mime"] == c["mime_type"], f"mime mismatch {f['mime']} {c['mime_type']}")
        return (c["uri"], f["mime"], f["size"])
    return media(f"data:{c['mime_type']};base64,{c['data']}", ("image/", "application/", "text/"))


async def gm_interact(req):
    if not gm_ok(req):
        return err(400, "invalid_request", "API key not valid. Please pass a valid API key.")
    b, seen = await req.json(), []
    try:
        need(req.headers.get("Api-Revision") == "2026-05-20" and req.query.get("alt") == "sse", "headers")
        need(b.get("store") is False and b.get("stream") is True, "store/stream")
        need(set(b) <= {"model", "system_instruction", "input", "store", "stream", "generation_config"}, str(set(b)))
        need(b["model"].startswith("gemini-"), "model")
        need(not CTL.get("gem", {}).get("classic"), "model does not support interactions")
        for s in b["input"]:
            need(s["type"] in ("user_input", "model_output"), "step type")
            for c in s["content"]:
                if c["type"] == "text":
                    need(c["text"], "empty text")
                    seen.append(("assistant" if s["type"] == "model_output" else "user", c["text"]))
                else:
                    need(c["type"] in ("image", "document", "video"), c["type"])
                    seen.append((c["type"], *gm_media(c)))
    except (Bad, KeyError, TypeError) as e:
        LOG.append({"who": "gem", "bad": repr(e)})
        return err(400, "invalid_request", repr(e))
    if CTL.get("gem", {}).get("longfilm") and any(s[0] == "video" for s in seen):
        return err(400, "invalid_request", "The input token count (1250000) exceeds the maximum number of tokens allowed (1048576).")
    LOG.append({"who": "gem", "system": b["system_instruction"], "seen": seen, "conf": b.get("generation_config")})
    step, text = await stage("gem", b["system_instruction"] + "\n" + "\n".join(str(s[1]) for s in seen if s[0] == "user"))
    if isinstance(step, int):
        return err(step, "rate_limit_exceeded" if step == 429 else "api_error", "mock")
    rows = [{"event_type": "interaction.created", "interaction": {"id": "", "status": "in_progress"}}, {"event_type": "step.start", "index": 0, "step": {"type": "thought"}},
            {"event_type": "step.delta", "index": 0, "delta": {"type": "text", "text": "（想）"}}, {"event_type": "step.stop", "index": 0}, {"event_type": "step.start", "index": 1, "step": {"type": "model_output"}},
            *({"event_type": "step.delta", "index": 1, "delta": {"type": "text", "text": c}} for c in chunks(text)), {"event_type": "step.stop", "index": 1},
            {"event_type": "interaction.completed", "interaction": {"id": "", "status": "completed", "model": b["model"]}}, "data: [DONE]"]
    return await sse(req, rows, cut=step == "cut")


async def gm_classic(req):
    if not gm_ok(req):
        return err(400, "invalid_request", "API key not valid.")
    m, b, seen = req.match_info["m"], await req.json(), []
    if not m.endswith(":streamGenerateContent"):
        raise web.HTTPNotFound()
    try:
        for c in b["contents"]:
            need(c["role"] in ("user", "model"), "role")
            for p in c["parts"]:
                if "text" in p:
                    seen.append(("assistant" if c["role"] == "model" else "user", p["text"]))
                elif "fileData" in p:
                    seen.append(("file", *gm_media({"uri": p["fileData"]["fileUri"], "mime_type": p["fileData"].get("mimeType")})))
                else:
                    seen.append(("inline", *media(f"data:{p['inlineData']['mimeType']};base64,{p['inlineData']['data']}", ("image/", "application/", "text/"))))
    except (Bad, KeyError) as e:
        return web.json_response({"error": {"code": 400, "message": repr(e), "status": "INVALID_ARGUMENT"}}, status=400)
    LOG.append({"who": "gem", "classic": 1, "system": b["systemInstruction"]["parts"][0]["text"], "seen": seen})
    step, text = await stage("gem", b["systemInstruction"]["parts"][0]["text"] + "\n" + "\n".join(str(s[1]) for s in seen if s[0] == "user"))
    if isinstance(step, int):
        return web.json_response({"error": {"code": step, "message": "mock"}}, status=step)
    cs = chunks(text)
    return await sse(req, [{"candidates": [{"content": {"role": "model", "parts": [{"text": "想", "thought": True}, {"text": c}]}, **({"finishReason": "STOP"} if i == len(cs) - 1 else {})}]} for i, c in enumerate(cs)], cut=step == "cut", named=False)


async def gm_upload(req):
    h = req.headers
    if h.get("X-Goog-Upload-Command") == "start":
        if not gm_ok(req) or h.get("X-Goog-Upload-Protocol") != "resumable":
            return err(400, "invalid_request", "start")
        id = f"f{len(FILES)}"
        FILES[id] = {"mime": h["X-Goog-Upload-Header-Content-Type"], "size": int(h["X-Goog-Upload-Header-Content-Length"]), "got": 0, "state": "PROCESSING", "polls": 0, "sha": hashlib.sha256()}
        return web.json_response({}, headers={"X-Goog-Upload-URL": f"http://{req.host}/upload/v1beta/files?id={id}"})
    f = FILES[req.query["id"]]
    if h["X-Goog-Upload-Command"] == "query":
        return web.Response(headers={"X-Goog-Upload-Size-Received": str(f["got"]), "X-Goog-Upload-Status": "active"})
    if int(h["X-Goog-Upload-Offset"]) != f["got"]:
        return err(400, "invalid_request", "offset")
    if CTL.get("gem", {}).pop("cutup", None):
        raw = await req.content.readexactly(1 << 20)
        f["got"] += len(raw)
        f["sha"].update(raw)
        req.transport.abort()
        return web.Response()
    raw = await req.read()
    f["got"] += len(raw)
    f["sha"].update(raw)
    if "finalize" in h["X-Goog-Upload-Command"]:
        if f["got"] != f["size"]:
            return err(400, "invalid_request", "size")
        LOG.append({"who": "upload", "id": req.query["id"], "size": f["size"], "sha": f["sha"].hexdigest(), "mime": f["mime"]})
        return web.json_response({"file": gm_file(req, req.query["id"])})
    return web.Response()


def gm_file(req, id):
    f = FILES[id]
    return {"name": f"files/{id}", "uri": f"https://generativelanguage.googleapis.com/v1beta/files/{id}", "mimeType": f["mime"], "state": f["state"], "sizeBytes": str(f["size"])}


async def gm_get(req):
    f, c = FILES[req.match_info["id"]], CTL.get("gem", {})
    if c.get("blip"):
        c["blip"] -= 1
        req.transport.abort()
        return web.Response()
    f["polls"] += 1
    if f["polls"] >= 2:
        f["state"] = "ACTIVE"
    return web.json_response(gm_file(req, req.match_info["id"]))


async def gm_del(req):
    if CTL.get("gem", {}).get("nodel"):
        return err(503, "service_unavailable", "later")
    LOG.append({"who": "gem", "del": req.match_info["id"]})
    return web.json_response({})


# ---- DeepSeek 和兼容接口 -----------------------------------------------
def ds_ok(req):
    return req.headers.get("Authorization") in ("Bearer sk-test-deepseek", "Bearer sk-compat")


async def flat_models(req):
    """有的家密钥不对时回 400，错误还是一句平的话。"""
    if req.headers.get("Authorization") != "Bearer sk-compat":
        return web.json_response({"code": "invalid-argument", "error": "Incorrect API key provided."}, status=400)
    return web.json_response({"data": [{"id": "grok-imagine"}, {"id": "grok-x"}]})


async def ds_models(req):
    if not ds_ok(req):
        return err(401, "invalid_request_error", "Authentication Fails")
    if req.path.startswith("/compat"):
        return web.json_response({"data": [{"id": "text-embedding-v4"}, {"id": "qwen-local"}]})
    return web.json_response({"object": "list", "data": [{"id": "deepseek-flash", "name": "DeepSeek Flash", "input_modalities": ["text", "image"]}, {"id": "deepseek-v4-pro", "name": "DeepSeek V4 Pro", "input_modalities": ["text"]}]})


async def ds_chat(req):
    if not ds_ok(req):
        return err(401, "invalid_request_error", "Authentication Fails")
    b, seen, compat = await req.json(), [], req.path.startswith("/compat")
    who = "qw" if compat else "ds"
    try:
        need(b["stream"] is True and b["messages"][0]["role"] == "system", "basic")
        need(set(b) <= {"model", "messages", "stream", "thinking", "reasoning_effort"}, str(set(b)))
        for m in b["messages"][1:]:
            if isinstance(m["content"], str):
                need(m["content"], "empty")
                seen.append((m["role"], m["content"]))
                continue
            for p in m["content"]:
                if p["type"] == "text":
                    seen.append((m["role"], p["text"]))
                elif p["type"] == "image_url":
                    need("pro" not in b["model"], "this model does not support image input")
                    need(not compat, "unknown variant `image_url`, expected `text`")
                    seen.append(("image", *media(p["image_url"]["url"], "image/")))
                elif p["type"] == "file":
                    need("pro" not in b["model"] and p["file_id"] in FILES, "file")
                    seen.append(("file", p["file_id"]))
                else:
                    raise Bad(p["type"])
    except (Bad, KeyError, TypeError) as e:
        LOG.append({"who": who, "bad": repr(e)})
        return err(400, "invalid_request_error", repr(e))
    LOG.append({"who": who, "model": b["model"], "system": b["messages"][0]["content"], "seen": seen, "think": [b.get("thinking"), b.get("reasoning_effort")]})
    step, text = await stage(who, b["messages"][0]["content"] + "\n" + "\n".join(str(s[1]) for s in seen if s[0] == "user"))
    if isinstance(step, int):
        return err(step, "x", "Insufficient Balance" if step == 402 else "mock")
    if compat:
        text = "<think>\n让我想想\n</think>\n\n" + text
    rows = [": keep-alive", *({"choices": [{"index": 0, "delta": {"reasoning_content": c}, "finish_reason": None}]} for c in ("想", "一想")), ": keep-alive",
            *({"model": b["model"], "choices": [{"index": 0, "delta": {"content": c}, "finish_reason": None}]} for c in chunks(text)),
            {"model": b["model"], "choices": [{"index": 0, "delta": {"content": ""}, "finish_reason": "stop"}]}, "data: [DONE]"]
    return await sse(req, rows, cut=step == "cut", named=False)


async def ds_files(req):
    if not ds_ok(req):
        return err(401, "x", "Authentication Fails")
    r, order, f = await req.multipart(), [], {}
    async for part in r:
        order.append(part.name)
        f[part.name] = await part.read() if part.name == "file" else await part.text()
        if part.name == "file":
            f["name"] = part.filename
    if CTL.get("ds", {}).get("nofile"):
        return err(422, "x", "parse failed")
    if order.index("purpose") > order.index("file") or f["purpose"] != "rich_layout_recognition" or not f["name"].endswith((".pdf", ".docx", ".pptx", ".doc", ".ppt")):
        return err(400, "x", f"order {order}")
    id = f"file-api-{len(FILES)}"
    FILES[id] = {"size": len(f["file"])}
    LOG.append({"who": "ds", "file": id, "size": len(f["file"]), "name": f["name"]})
    return web.json_response({"id": id, "object": "file", "bytes": len(f["file"])})


async def ds_del(req):
    LOG.append({"who": "ds", "del": req.match_info["id"]})
    return web.json_response({"deleted": True})


async def push(req):
    PUSHED.append({"to": req.match_info["id"], "head": dict(req.headers), "body": base64.b64encode(await req.read()).decode()})
    return web.Response(status=CTL.get("push", {}).get("status", 201))


async def live(req):
    """一场还没播完的直播：清单没有结尾。"""
    return web.Response(text="#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:7\n" + "#EXTINF:2.0,\nseg.ts\n" * 3, content_type="application/vnd.apple.mpegurl")


async def hang(req):
    """一个接了电话不说话的网站。"""
    await asyncio.sleep(120)
    return web.Response()


# ---- 控制 --------------------------------------------------------------
async def ctl(req):
    o = await req.json()
    if o.get("reset"):
        CTL.clear()
        LOG.clear()
        PUSHED.clear()
    if "who" in o:
        CTL.setdefault(o.pop("who"), {}).update(o)
    return web.json_response({})


async def log(req):
    return web.json_response({"log": LOG, "push": PUSHED})


def make():
    a = web.Application(client_max_size=256 << 20)
    r = a.router
    r.add_get("/v1/models", oa_models)
    r.add_post("/v1/responses", oa_responses)
    r.add_get("/api/accounts/authorize", authorize)
    r.add_post("/api/accounts/oauth/token", token)
    r.add_post("/api/accounts/oauth/revoke", revoke)
    r.add_get("/.well-known/jwks.json", jwks)
    r.add_get("/v1beta/models", gm_models)
    r.add_post("/v1beta/interactions", gm_interact)
    r.add_post("/v1beta/models/{m}", gm_classic)
    r.add_post("/upload/v1beta/files", gm_upload)
    r.add_get("/v1beta/files/{id}", gm_get)
    r.add_delete("/v1beta/files/{id}", gm_del)
    for base in ("", "/compat/v1"):
        r.add_get(base + "/models", ds_models)
        r.add_post(base + "/chat/completions", ds_chat)
    r.add_get("/flat/v1/models", flat_models)
    r.add_post("/files", ds_files)
    r.add_delete("/files/{id}", ds_del)
    r.add_post("/push/{id}", push)
    r.add_get("/live.m3u8", live)
    r.add_get("/hang.mp4", hang)
    r.add_post("/ctl", ctl)
    r.add_get("/log", log)
    return a


if __name__ == "__main__":
    sys.path.insert(0, __file__.replace("\\", "/").rsplit("/", 1)[0])
    web.run_app(make(), host="127.0.0.1", port=int(sys.argv[1]) if len(sys.argv) > 1 else 8790, print=lambda *_: print("mock ready", flush=True), access_log=None)
