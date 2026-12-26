"""替某一位 AI 准备它该听到的一切：谁说了什么，附了哪些图片和文件。"""
import datetime

from . import util
from .net import Dead

WEEK = "一二三四五六日"


class Ask:
    def __init__(self, system):
        self.system = system
        self.turns = []          # {'role': 'user'|'assistant', 'parts': [...]}
        self.read = set()        # 这一位真正读到的文件
        self.note = None         # 名字旁边那行小字

    def add(self, role, parts):
        if self.turns and self.turns[-1]["role"] == role:
            self.turns[-1]["parts"] += parts
        else:
            self.turns.append({"role": role, "parts": list(parts)})


def text(t):
    return {"t": "text", "text": t}


def rules(name, others, model_sees=True):
    d = datetime.datetime.now().astimezone()
    s = [f"你是 {name}。这里是「曲水」，一个人和几位 AI 一起聊天的地方。现在是 {d:%Y} 年 {d.month} 月 {d.day} 日，星期{WEEK[d.weekday()]}，{d:%H:%M}（{d:%Z}）。"]
    if others:
        s.append(f"""这是一场群聊，在座的还有 {"、".join(others)}。大家按次序发言，你能看到前面每一位说过的话：标着〔我〕的是提问的人，标着〔名字〕的是那位 AI 说的，没有标记的是你自己以前说的。
轮到你时：
- 先弄清提问的人要什么，再看前面几位说了什么。他们说清楚的不用重复；能补充就补充，不同意就说出理由，有错就指出来，也可以接着他们的想法往下推。
- 如果没有新东西可说，用一两句话表明态度就好。
- 只代表你自己说话，不替别人发言，开头不写自己的名字，也不要模仿〔〕这种标记。""")
    s.append("用提问的人的语言回答。直接说内容，不寒暄，不复述问题。需要时用 Markdown：小标题、列表、表格、代码块；公式写成 $…$ 或 $$…$$。")
    return "\n\n".join(s)


async def build(app, p, conv, m, say, scale=1.0):
    """p 是供应商，m 是给它留的那一行。只取这一行之前、最近一次新话题之后的内容。"""
    s, me = app.store, p.ai["id"]
    for i in (s.get("msgs", m["round"]) or {}).get("files") or []:
        if (f := s.get("files", i)) and f.get("maybe") and not f.get("gone"):
            say("先看看那条链接")
            await app.reader.sure(f)
    ais = {a["id"]: a for a in s.find("ais")}
    group = len(conv["members"]) > 1
    ask = Ask(rules(p.ai["name"], [ais[i]["name"] for i in conv["members"] if i != me and i in ais] if group else []))

    edge = s.db.execute("SELECT COALESCE(MAX(seq),0) FROM msgs WHERE conv=? AND gone=0 AND seq<? AND json_extract(body,'$.by')='topic'", (conv["id"], m["seq"])).fetchone()[0]
    rows = s.find("msgs", "conv=? AND gone=0 AND seq>? AND seq<? AND json_extract(body,'$.state')='ok'", (conv["id"], edge, m["seq"]), "ORDER BY seq")

    # 从新往旧装，装满为止；最近一轮无论如何都要在
    room, keep = int(p.room * scale), []
    for r in reversed(rows):
        cost = len(r["text"]) + 40
        if keep and room < cost and r["round"] != m["round"]:
            break
        room -= cost
        keep.append(r)
    keep.reverse()

    # 附件同样从新往旧，装不下的只留名字
    box = Box(app, p, m["round"], say, scale)
    full = {}
    for r in reversed(keep):
        for f in reversed(r.get("files") or []):
            row = s.get("files", f)
            if row and f not in full:
                full[f] = await box.take(row, r["round"])

    label = (lambda n: f"〔{n}〕\n") if group else (lambda n: "")
    for r in keep:
        if r["by"] == me:
            ask.add("assistant", [text(r["text"])])
            continue
        if r["by"] != "me":
            ask.add("user", [text(label(ais.get(r["by"], {}).get("name", "另一位")) + r["text"])])
            continue
        parts, head = [], label("我")
        if q := r.get("quote"):
            who = "我自己" if q["by"] == "me" else ais.get(q["by"], {}).get("name", "")
            head += f"（引用{who}说过的：“{q['text']}”）\n"
        for f in r.get("files") or []:
            parts += full.get(f) or []
        body = r["text"] or ("（只发了文件，没有写字）" if r.get("files") else "")
        ask.add("user", [*parts, text(head + body)])
    if not ask.turns or ask.turns[-1]["role"] == "assistant":
        ask.add("user", [text("请接着说。")])
    if group:
        ask.add("user", [text(f"（现在轮到 {p.ai['name']} 说。）")])
    ask.read, ask.note = box.read, box.note
    return ask


class Box:
    """按这位 AI 的本事，把一个文件变成它能读的几样东西。"""

    def __init__(self, app, p, round, say, scale):
        self.app, self.r, self.p, self.round, self.say, self.scale = app, app.reader, p, round, say, scale
        self.bytes, self.images, self.chars = int(p.max_bytes * scale), int(p.max_images * scale) or 1, int(p.room * .8 * scale)
        self.read, self.note = set(), None

    async def take(self, f, round):
        name, fresh = f.get("name") or "文件", round == self.round
        try:
            got = await (self.video(f, fresh) if f["kind"] == "video" else self.plain(f, fresh))
        except FileNotFoundError:
            return [text(f"[{name}：原文件已经不在了]")]
        if got is None:
            return [text(f"[{name}：{f.get('label') or '较早发的文件'}，发得比较早，这里没有再附上]")]
        self.read.add(f["id"])
        return got

    def fits(self, path):
        n = path.stat().st_size
        if n > self.bytes:
            return False
        self.bytes -= n
        return True

    def words(self, t, name):
        """给文字版。太长的截断并说明。"""
        if self.chars <= 400:
            return None
        cut = t[: self.chars]
        self.chars -= len(cut)
        tail = f"\n（后面还有大约 {len(t) - len(cut)} 字，没有放进来）" if len(cut) < len(t) else ""
        fence = "`" * (4 if "```" in cut else 3)
        return text(f"文件《{name}》的内容：\n{fence}\n{cut}\n{fence}{tail}")

    async def image(self, path, mime, name, f):
        if self.images <= 0 or not self.fits(path):
            return None
        self.images -= 1
        return {"t": "image", "path": path, "mime": mime, "name": name, "file": f}

    async def plain(self, f, fresh):
        kind, name, p = f["kind"], f.get("name") or "文件", self.p
        if kind == "image":
            pic = await self.r.image(f)
            if not pic:
                return [text(f"[图片《{name}》：打不开，可能没有传完整，或者文件已经损坏]")]
            if not p.sees:
                d = await self.r.describe(f, self.p.ai, self.say)
                if not d:
                    return [text(f"[图片《{name}》：这个模型看不了图，也没有别的 AI 能代为描述]")]
                if fresh:
                    self.note = f"图片由 {d['by']} 描述"
                return [text(f"图片《{name}》，由 {d['by']} 描述：\n{d['text']}")]
            got = await self.image(*pic, name, f)
            return got and [text(f"图片《{name}》："), got]
        if kind in ("text", "code"):
            got = self.words(await self.r.text(f), name)
            return got and [got]
        if kind in ("pdf", "word", "ppt", "sheet"):
            doc = await p.document(f, self.r)
            if doc and (doc.get("remote") or self.fits(doc["path"])):
                return [text(f"文件《{name}》："), {"t": "doc", "name": doc.get("name") or name, "file": f, **doc}]
            return await self.as_text(f, name)
        t = await self.r.text(f)
        if t:
            got = self.words(t, name)
            return got and [got]
        if kind == "audio":
            return [text(f"[{f.get('label') or '录音'}《{name}》：{'没有听出有人说话' if self.app.voice.ready else '主机还没有装听写组件，听不了。装法：设置里的“听写组件”'}]")]
        return [text(f"[文件《{name}》：{f.get('label') or ''}，这种格式读不出文字]")]

    async def as_text(self, f, name):
        """没有原生读法：文字版，扫描件再加页面图。"""
        t, out = await self.r.text(f), []
        if t.strip():
            got = self.words(t, name)
            if not got:
                return None
            out.append(got)
        if self.p.sees and f["kind"] in ("pdf", "ppt") and len(t.strip()) < 60 * max(1, f.get("pages") or 1):
            for i, path in enumerate(await self.r.pages(f, min(12, self.images))):
                if got := await self.image(path, "image/jpeg", name, f):
                    out += [text(f"《{name}》第 {i + 1} 页："), got]
        return out or [text(f"[文件《{name}》：没有读出文字]")]

    async def video(self, f, fresh):
        p, name = self.p, f.get("title") or f.get("name") or "视频"
        if p.films and self.scale > .9 and (fresh or (f.get("dur") or 9999) <= 300):         # 原片太长装不下，第二次就改读笔记
            try:
                part = await p.film(f, self.r, self.say)
            except Dead as e:
                if e.code not in ("film", "big", "bad"):
                    raise
                part = None
            if part:
                if fresh:
                    self.note = "看了原片"
                return [text(f"视频《{name}》："), {"t": "video", "file": f, **part}]
        w = await self.r.watch(f, self.p.ai, self.say, fresh)
        if not w or not w.get("text"):
            return [text(f"[视频《{name}》（{f.get('link') or '本地文件'}）：{(w or {}).get('why') or '没能取到内容'}。请照实说明你没有看到这个视频，不要猜它讲了什么。]")]
        head = {"gem": "由 Gemini 看完原片后写的笔记", "sub": "根据字幕整理", "asr": "根据声音听写", "pic": "主机截下的画面"}[w["how"]]
        out = [text(f"视频《{name}》{'，全长 ' + util.clock(f['dur']) if f.get('dur') else ''}。下面是{head}：\n{w['text'][: max(4000, self.chars)]}")]
        self.chars -= len(w["text"])
        shots = 0
        if p.sees:
            for t, path in w.get("frames") or []:
                if got := await self.image(path, "image/jpeg", name, f):
                    out += [text(f"画面 {util.clock(t)}："), got]
                    shots += 1
        if fresh:
            if w["how"] == "gem":
                self.note = ("看过原片" if p.ai["kind"] == "gemini" else "读了 Gemini 的笔记") + ("和关键画面" if shots and p.ai["kind"] != "gemini" else "")
            else:
                self.note = ("看了截图" if shots else None) if w["how"] == "pic" else ("读了字幕" if w["how"] == "sub" else "读了听写稿") + ("和截图" if shots else "")
        return out
