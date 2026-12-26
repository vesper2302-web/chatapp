"""收下文件，认出来，备好各位 AI 能读的样子。每个文件一个文件夹：media/<id>/。"""
import asyncio
import json
import logging
import mimetypes
import os
import re
import shutil
import threading
import time
import urllib.parse

from aiohttp import web

from .. import config, util
from ..db import dump, public
from ..net import BROKEN, Dead, Flaky
from ..util import Oops, now
from ..ai.compat import Again
from . import docs, film, office

log = logging.getLogger("reader")
ID = re.compile(r"^[A-Za-z0-9_-]{6,40}$")
PLAIN = ("PNG", "JPEG", "WEBP", "MPO")          # 各家都收的图
CLEAN = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp", "GIF": "image/gif", "MPO": "image/jpeg"}
VIDEO_MIME = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mov", ".webm": "video/webm", ".avi": "video/avi", ".wmv": "video/wmv", ".flv": "video/x-flv", ".mpg": "video/mpg", ".mpeg": "video/mpeg", ".3gp": "video/3gpp"}

NOTES = """你在替一场群聊看一段视频。其他人看不到它，只能靠你的笔记参与讨论。请从头到尾看完，画面和声音都要，一律用中文写，只写下面三部分：

## 概要
三到六句话：这是什么视频，谁在做什么，主要观点或情节，结论是什么。

## 时间线
按顺序写，每行以 [分:秒] 开头（超过一小时写 [时:分:秒]），写清那一刻说了什么，画面里有什么：人物、动作、屏幕上的字、图表里的数字。内容密的地方写密一些，总共不超过 {n} 行。
对理解最要紧、值得看一眼画面的那些行，在行末加一个 ◆，一共 6 到 12 处，时间点要准。

## 原话
最值得引用的三到八句原话，带时间点。没有人说话就写“没有对白”。"""


class Errand:
    """一件耗时的活，比如取视频、换格式。几处同时要就等同一份；都走开了才叫停。"""

    def __init__(self):
        self.says, self.last, self.stop, self.task = [], None, threading.Event(), None

    def tell(self, t):
        self.last = t
        for say in self.says:
            say(t)


class Reader:
    def __init__(self, app):
        self.app, self.s = app, app.store
        self.locks, self.asked, self.errands = {}, {}, {}
        (config.MEDIA / ".up").mkdir(parents=True, exist_ok=True)

    async def errand(self, key, work, say=None):
        while (e := self.errands.get(key)) and e.stop.is_set():
            await asyncio.wait([e.task])                    # 刚叫停的那份还没收完手，等它让开
        if not e:
            e = self.errands[key] = Errand()
            e.task = self.app.spawn(work(e), quiet=True)
            e.task.add_done_callback(lambda _: self.errands.pop(key, None))
        elif say and e.last:
            say(e.last)
        mine = say or (lambda t: None)
        e.says.append(mine)
        try:
            return await asyncio.shield(e.task)
        finally:
            e.says.remove(mine)
            if not e.says:
                e.stop.set()

    # ---- 位置
    def dir(self, f):
        id = f if isinstance(f, str) else f["id"]
        if not ID.match(id):
            raise Oops("文件编号不对")
        return config.MEDIA / id

    def source(self, f):
        p = self.dir(f) / f"source.{f.get('ext') or 'bin'}"
        if not p.exists():
            raise FileNotFoundError(p)
        return p

    def ext(self, f):
        return f.get("ext") or ""

    def lock(self, key):
        return self.locks.setdefault(key, asyncio.Lock())

    def remember(self, f, slot, val):
        """记下交给供应商的副本，下次不用重传。"""
        row = self.s.get("files", f["id"])
        if row:
            row["_"].setdefault("remote", {})[slot] = val
            f["_"] = row["_"]
            with self.s.tx():
                self.s.put("files", row)

    def forget_remote(self, prefix):
        with self.s.tx():
            for row in self.s.find("files", "gone=0 AND priv LIKE '%\"remote\"%'"):
                r = row["_"].get("remote") or {}
                keep = {k: v for k, v in r.items() if not k.startswith(prefix)}
                if keep != r:
                    row["_"]["remote"] = keep
                    self.s.put("files", row)

    def discard(self, f):
        """真正删掉：本机文件夹，和还留在供应商那边的副本。"""
        away = [["gemini" if slot.startswith("gem:") else "deepseek", v.get("name") or v.get("id"), now()] for slot, v in (f["_"].get("remote") or {}).items()]
        if away:
            self.s.set_meta("away", json.dumps(self._away() + away))
            self.app.spawn(self.clear(), quiet=True)
        d = self.dir(f)
        if d.parent == config.MEDIA:
            shutil.rmtree(d, ignore_errors=True)

    def _away(self):
        return json.loads(self.s.meta("away") or "[]")

    async def clear(self):
        """请供应商删掉那边的副本。没连上的记着，下次整理时接着删，一周后作罢。"""
        from .. import ai
        async with self.lock("away"):
            for row in self._away():
                kind, name, at = row
                done = at < now() - 7 * 864e5
                for a in self.s.find("ais", "gone=0"):
                    p = ai.provider(self.app, a) if a["kind"] == kind and a["via"] == "key" else None
                    if p and p.secret:
                        try:
                            done = await p.forget(name) < 500 or done
                        except Flaky:
                            pass
                if done:
                    self.s.set_meta("away", json.dumps([x for x in self._away() if x != row]))

    # ---- 收文件：分块，断了从断点接着传
    async def upload(self, req):
        id, q = req.match_info["id"], req.query
        if not ID.match(id):
            raise Oops("文件编号不对")
        part = config.MEDIA / ".up" / id
        row = self.s.get("files", id)
        if row and not row.get("gone"):
            return web.json_response({"at": row.get("size", 0), "file": public(row)}, dumps=dump)
        have = part.stat().st_size if part.exists() else 0
        if req.method == "GET":
            return web.json_response({"at": have})
        at, total, name = int(q.get("o", 0)), int(q["n"]), (q.get("name") or "文件")[:240]
        if total > 20 << 30 or shutil.disk_usage(config.MEDIA).free < total + (1 << 30):
            raise Oops("主机的硬盘放不下这个文件", "disk", 507)
        async with self.lock("up" + id):
            have = part.stat().st_size if part.exists() else 0
            if at != have:
                return web.json_response({"at": have}, status=409)
            with open(part, "ab") as fh:
                async for chunk in req.content.iter_chunked(1 << 18):
                    fh.write(chunk)
                    have += len(chunk)
                    if have > total:
                        raise Oops("文件大小对不上")
            if have < total:
                return web.json_response({"at": have})
            row = await self.settle(id, part, os.path.basename(name.replace("\\", "/")))
        return web.json_response({"at": have, "file": public(row)}, dumps=dump)

    async def settle(self, id, path, name):
        """传完了：归位，认出来，做缩略图。"""
        d = config.MEDIA / id
        d.mkdir(exist_ok=True)
        ext = docs.ext_of(name)
        src = d / f"source.{ext or 'bin'}"
        os.replace(path, src)
        f = {"id": id, "name": name, "state": "ready", "at": now(), "_": {}, **await asyncio.to_thread(docs.look, src, name)}
        f["ext"] = ext
        try:
            await asyncio.to_thread(self._dress, f, src, d)
        except Exception as e:
            log.warning("%s 的预览没做成：%r", id, e)
        with self.s.tx():
            self.s.put("files", f)
        return f

    def _dress(self, f, src, d):
        if f["kind"] == "image":
            try:
                docs.shrink(src, d / "thumb.webp", 1000, 82)
            except Exception:                               # 没传完整的图，能看多少看多少
                docs.shrink(src, d / "thumb.webp", 1000, 82, loose=True)
                f["torn"] = 1
            f["thumb"] = 1
            if f.get("torn") or f.get("fmt") not in CLEAN or max(f["w"], f["h"]) > 5000 or (f["size"] > 8 << 20 and not f.get("moving")):
                docs.shrink(src, d / "view.jpg", 3200, 90, "JPEG", bool(f.get("torn")))
                f["view"] = 1
        elif f["kind"] == "video":
            f.update({k: v for k, v in film.probe(src).items() if k != "sound"})
            if film.poster(src, d / "poster.jpg", f.get("dur")):
                f["poster"] = 1
            f["label"] = " · ".join(t for t in ("视频", util.clock(f["dur"]) if f.get("dur") else "", util.size_text(f["size"])) if t)
        elif f["kind"] == "audio":
            f["dur"] = film.probe(src).get("dur")
            f["label"] = " · ".join(t for t in ("录音", util.clock(f["dur"]) if f["dur"] else "", util.size_text(f["size"])) if t)

    # ---- 视频链接
    def ask(self, url):
        """名单以外的网站，先弄清这一页是不是真有视频。同一条只问一次。"""
        if url not in self.asked:
            for k in [k for k, t in self.asked.items() if t.done()][:-200]:
                del self.asked[k]
            self.asked[url] = self.app.spawn(self._ask(url))
        return self.asked[url]

    async def _ask(self, url):
        if not await asyncio.to_thread(film.knows, url):
            return None
        try:
            got = await asyncio.wait_for(asyncio.to_thread(film.info, url), 20)
        except Exception as e:
            log.info("这一页没有视频 %s：%s", url[:80], str(e)[:160] or type(e).__name__)
            if isinstance(e, TimeoutError) or film.offline(e):
                self.asked.pop(url, None)                   # 是网络的事，下次再问
            return None
        return got if got["solo"] and not got["live"] else None

    async def look(self, a, req=None):
        """输入框里贴了一条链接：是不是视频？"""
        url = str(a.get("url") or "").strip()[:2000]
        return {"film": 1 if util.LINK.fullmatch(url) and (util.FILM.search(url) or await asyncio.shield(self.ask(url))) else 0}

    def may(self, url):
        """没来得及确认就发出来的链接，有没有可能是视频。"""
        t = self.asked.get(url)
        return bool(t.result()) if t and t.done() and not t.cancelled() and not t.exception() else film.warm and film.knows(url)

    async def sure(self, f):
        """等它确认。不是视频就撤掉卡片，链接照旧是一行字。"""
        got = await asyncio.shield(self.ask(f["link"]))
        f = self.s.get("files", f["id"])
        if not f or f.get("gone") or not f.get("maybe"):
            return got
        with self.s.tx():
            self.s.put("files", {**f, "maybe": None, "gone": 0 if got else 1})
            for m in self.s.find("msgs", "conv=? AND gone=0 AND body LIKE ?", (f.get("conv"), f'%"{f["id"]}"%')):
                if got:
                    m["text"] = re.sub(r"[ \t]{2,}", " ", m["text"].replace(f["link"], "")).strip()      # 和输入框里一样：变成卡片就不留网址
                else:
                    m["files"] = [x for x in m["files"] if x != f["id"]] or None
                self.s.put("msgs", m)
            if c := self.s.get("convs", f.get("conv") or ""):
                self.s.put("convs", self.app.chat.gist(c))
        return got

    async def early(self):
        """开机后把认网址的规则备好；上次没认完的接着认。"""
        for f in self.s.find("files", "gone=0 AND json_extract(body,'$.state')='reading'"):
            if f.get("link"):
                self.app.spawn(self._learn(f["id"], f["link"], f.get("yt")))
        await asyncio.sleep(3)
        await asyncio.to_thread(film.knows, "https://example.com/")

    def link(self, a, req=None):
        url, id = str(a.get("url") or "").strip()[:2000], a.get("file") or util.uid("f")
        if not util.LINK.fullmatch(url) or not ID.match(id):
            raise Oops("这不像一条链接")
        if self.s.get("files", id):
            return {"file": id}
        host = re.sub(r"^(www|m)\.", "", urllib.parse.urlsplit(url).hostname or "")
        yt = util.YOUTUBE.search(url)
        with self.s.tx():
            self.s.put("files", {"id": id, "kind": "video", "name": url.split("://", 1)[1].removeprefix("www.")[:80], "link": url, "host": {"youtu.be": "youtube.com", "b23.tv": "bilibili.com"}.get(host, host),
                                 "yt": yt[1] if yt else None, "state": "reading", "label": "视频链接", "at": now(), "maybe": 1 if a.get("maybe") else None, "_": {}})
        self.app.spawn(self._learn(id, url, yt and yt[1]))
        return {"file": id}

    async def _learn(self, id, url, yt):
        """查标题、长度和封面。查不到不影响使用。"""
        got, thumb = {}, None
        d = config.MEDIA / id
        d.mkdir(exist_ok=True)
        if (self.s.get("files", id) or {}).get("maybe") and not await self.sure({"id": id, "link": url}):
            return
        try:
            if yt:
                st, _, o = await self.app.net.json("GET", "https://www.youtube.com/oembed?format=json&url=" + urllib.parse.quote(f"https://www.youtube.com/watch?v={yt}", safe=""), timeout=12)
                if st == 200:
                    got, thumb = {"title": o.get("title"), "author": o.get("author_name")}, f"https://i.ytimg.com/vi/{yt}/hqdefault.jpg"
                    await self._poster(id, d, thumb, got)
        except Flaky:
            pass
        try:
            more = self.asked[url].result() if url in self.asked and self.asked[url].done() else None
            more = more or await asyncio.wait_for(asyncio.to_thread(film.info, url), 60)
            got = {**{k: v for k, v in more.items() if k not in ("thumb", "solo") and v}, **{k: v for k, v in got.items() if v}}
            if not got.get("poster") and more.get("thumb"):
                await self._poster(id, d, more["thumb"], got)
        except Exception as e:
            log.info("查不到 %s：%s", url[:80], str(e)[:200])
        self._settle_link(id, got)

    def _settle_link(self, id, got):
        row = self.s.get("files", id)
        if row and not row.get("gone"):
            row.update({k: v for k, v in got.items() if v is not None}, state="ready")
            with self.s.tx():
                self.s.put("files", row)

    async def _poster(self, id, d, url, got):
        try:
            async with self.app.net.s.get(url, headers={"Referer": url}) as r:
                raw = await r.read() if r.status == 200 else b""
            if raw:
                (d / "poster.raw").write_bytes(raw[: 12 << 20])
                await asyncio.to_thread(docs.shrink, d / "poster.raw", d / "poster.jpg", 960, 84, "JPEG")
                (d / "poster.raw").unlink(missing_ok=True)
                got["poster"] = 1
                self._settle_link(id, got)
        except Exception as e:
            log.info("封面没取到：%r", e)

    # ---- 给 AI 的样子
    async def image(self, f):
        """看得清、又不过大的一张。坏得打不开就返回 None。"""
        src, d, whole = self.source(f), self.dir(f), f.get("thumb") and not f.get("torn")
        if whole and f.get("fmt") in PLAIN and not f.get("moving") and max(f.get("w", 0), f.get("h", 0)) <= 2048 and f["size"] <= 4 << 20:
            return src, CLEAN[f["fmt"]]
        out = d / "ai.jpg"
        async with self.lock(f["id"]):
            try:
                if not out.exists():
                    await asyncio.to_thread(docs.shrink, src, out, 2048, 90, "JPEG", bool(f.get("torn")))
            except Exception as e:
                log.info("这张图打不开 %s：%r", f["id"], e)
                return None
        return out, "image/jpeg"

    async def text(self, f):
        d = self.dir(f)
        out = d / "text.txt"
        async with self.lock(f["id"]):
            if out.exists():
                return out.read_text("utf-8")
            src, ext, kind = self.source(f), self.ext(f), f["kind"]
            try:
                if kind == "audio":
                    if not self.app.voice.ready:
                        return ""                           # 装好以后再来
                    rows = await self.app.voice.file(src)
                    t = film.script(rows, 15)
                else:
                    if kind == "sheet" and ext in ("xls", "ods"):
                        src, ext = await office.convert("excel", src, d / "sheet.xlsx") or src, "xlsx"
                    elif kind in ("word", "ppt") and ext in ("doc", "ppt", "pps"):
                        src, ext, kind = await office.convert("word" if kind == "word" else "ppt", src, d / "doc.pdf") or src, "pdf", "pdf"
                    t = await asyncio.to_thread(docs.text_of, src, kind, ext)
            except Exception as e:
                log.warning("%s 取不出文字：%r", f.get("name"), e)
                return ""
            t = t.replace("\r\n", "\n").replace("\r", "\n").replace("\0", "")
            with docs.fresh(out) as tmp:
                tmp.write_text(t, "utf-8", errors="replace", newline="\n")
            return t

    async def pdf(self, f):
        """Word、PPT 转成 PDF。没有 Office 就返回 None。"""
        d = self.dir(f)
        async with self.lock(f["id"]):
            return await office.convert("word" if f["kind"] == "word" else "ppt", self.source(f), d / "doc.pdf")

    async def pages(self, f, n):
        d = self.dir(f)
        src = self.source(f) if f["kind"] == "pdf" else await self.pdf(f)
        if not src or n <= 0:
            return []
        try:
            return await asyncio.to_thread(docs.pdf_pages, src, d, n)
        except Exception as e:
            log.warning("页面图没画成：%r", e)
            return []

    # ---- 给人看的页面
    async def leaves(self, f):
        """每一页的高宽比。Word、PPT 先由本机的 Office 排好版；排不了就返回空，界面改看文字。"""
        if f["kind"] not in ("pdf", "word", "ppt"):
            return []
        try:
            src = self.source(f) if f["kind"] == "pdf" else await self.pdf(f)
            return await asyncio.to_thread(docs.pdf_shape, src) if src else []
        except Exception as e:
            log.info("%s 不能按页看：%r", f.get("name"), e)
            return []

    async def leaf(self, f, n):
        out = self.dir(f) / f"leaf-{n}.jpg"
        if not out.exists():
            src = self.source(f) if f["kind"] == "pdf" else self.dir(f) / "doc.pdf"
            if f["kind"] not in ("pdf", "word", "ppt") or not src.exists():
                return None
            await asyncio.to_thread(docs.pdf_leaf, src, n - 1, out)
        return out

    def _helper(self, kinds, me):
        """找一位能帮忙的：先 Gemini，再别的能看图的。"""
        from .. import ai
        rows = [a for a in self.s.find("ais", "gone=0") if a["id"] != me["id"]]
        for a in sorted(rows, key=lambda a: (a["kind"] != "gemini", a["sort"])):
            p = ai.provider(self.app, a)
            if ai.usable(self.app, a) and (p.films if "film" in kinds else p.sees):
                yield p

    async def describe(self, f, me, say):
        row = self.s.get("files", f["id"])
        if row["_"].get("desc"):
            return row["_"]["desc"]
        from .. import context
        pic = await self.image(f)
        if not pic:
            return None
        path, mime = pic
        for p in self._helper(("image",), me):
            say(f"先请 {p.ai['name']} 描述图片")
            ask = context.Ask("你在替一位看不到图片的朋友描述图片。")
            ask.add("user", [{"t": "image", "path": path, "mime": mime, "name": f.get("name"), "file": f},
                             context.text("把这张图描述清楚：整体是什么，有哪些细节，图里的文字、数字和表格照原样抄下来。只写描述，用中文。")])
            try:
                out = await p.reply(ask)
            except (Dead, Flaky) as e:
                log.info("%s 描述图片没成：%s", p.ai["name"], e.text)
                continue
            row = self.s.get("files", f["id"])
            row["_"]["desc"] = {"by": p.ai["name"], "text": out.text}
            with self.s.tx():
                self.s.put("files", row)
            return row["_"]["desc"]
        return None

    # ---- 视频
    def video_mime(self, path):
        return VIDEO_MIME.get(path.suffix.lower(), "video/mp4")

    async def film(self, f, say=None, sound=True):
        """本机上的一份视频文件。链接的先取下来。"""
        if not f.get("link"):
            src = self.source(f)
            if src.suffix.lower() in VIDEO_MIME:
                return src
            out = self.dir(f) / "film.mp4"          # mkv 之类，换成 mp4

            async def fit(e):
                e.tell("正在整理视频格式")
                return out if await asyncio.to_thread(film.fit, src, out, False, e.stop) else src
            return out if out.exists() else await self.errand("film" + f["id"], fit, say)
        d = self.dir(f)
        d.mkdir(exist_ok=True)
        return next(d.glob("film.*"), None) or await self.errand("film" + f["id"], lambda e: self._fetch(f, d, sound, e), say)

    async def _fetch(self, f, d, sound, e):
        t, no = self.app.memo.get(("nofilm", f["id"]), (0, ""))             # 刚试过取不到，后面几位不用再等一遍
        if time.time() - t < 90:
            raise Dead(no, "film")
        loop = asyncio.get_running_loop()
        e.tell("正在取视频")
        try:
            path = await asyncio.to_thread(film.download, f["link"], d / "film.mp4", sound, lambda p: loop.call_soon_threadsafe(e.tell, f"正在取视频 {p}%"), e.stop)
            await self._face(f, path)
            return path
        except Exception as x:
            if e.stop.is_set():
                raise
            log.warning("视频没取到 %s：%s", f["link"][:80], str(x)[:300])
            no = x.text if isinstance(x, Dead) else film.why(x)
            self.app.memo[("nofilm", f["id"])] = (time.time(), no)
            raise Dead(no, "film") from x

    async def _face(self, f, path):
        """网站没给封面或长度的，从取到的视频里补上。"""
        row = self.s.get("files", f["id"]) or {}
        if row.get("poster") and row.get("dur"):
            return
        got = await asyncio.to_thread(film.probe, path)
        dur = row.get("dur") or got.get("dur")
        face = row.get("poster") or await asyncio.to_thread(film.poster, path, self.dir(f) / "poster.jpg", dur)
        self._settle_link(f["id"], {"dur": dur, "w": got.get("w"), "h": got.get("h"), "poster": 1 if face else None})

    async def playable(self, f):
        """浏览器放得了的一份。原片放不了时才会来要，换好就留着。"""
        if f.get("link"):
            return next(self.dir(f).glob("film.*"), None)
        out = self.dir(f) / "play.mp4"

        async def fit(e):
            return out if await asyncio.to_thread(film.fit, self.source(f), out, True, e.stop) else None
        return out if out.exists() else await self.errand("play" + f["id"], fit)

    async def watch(self, f, me, say, fresh=True):
        """看一遍，留下笔记和关键画面。每个视频只看一次，大家共用。fresh：是这一轮发来的。"""
        d, memo = self.dir(f), self.app.memo
        d.mkdir(exist_ok=True)
        keep = d / "notes.json"
        t, no = memo.get(("blind", f["id"]), (0, ""))
        if not fresh and not keep.exists() and time.time() - t < 3600:
            return {"why": no}                              # 早先发的、那时就没取到：不让后面每句话都等它
        if not keep.exists():
            say("正在看原片" if me["kind"] == "gemini" else "先等视频看完")
        async with self.lock("watch" + f["id"]):
            old = self._notes(d, keep)
            if old and (not fresh or self._enough(old)):
                return old
            got = await self._watch(self.s.get("files", f["id"]), d, me, say)
            if not got.get("text"):
                memo[("blind", f["id"])] = (time.time(), got["why"])
                return old or got
            with docs.fresh(keep) as tmp:
                tmp.write_text(json.dumps(got, ensure_ascii=False), "utf-8")
            row = self.s.get("files", f["id"])
            row.update(notes=got["how"])
            with self.s.tx():
                self.s.put("files", row)
            return self._notes(d, keep)

    def _notes(self, d, keep):
        if not keep.exists():
            return None
        o = json.loads(keep.read_text("utf-8"))
        o["frames"] = [(t, d / n) for t, n in o.get("frames") or [] if (d / n).exists()]
        return o

    def _enough(self, o):
        """重新回答时，上次的笔记还够用吗。当时缺 Gemini、缺听写组件，或者 Gemini 一时没接上，补齐了就值得重看一遍。"""
        return o["how"] == "gem" or not (o.get("lone") and self._seer() or o.get("deaf") and self.app.voice.ready or time.time() > o.get("until", 1e12))

    def _seer(self):
        """能看原片的那位。"""
        from .. import ai
        return next((p for a in self.s.find("ais", "gone=0") if a["kind"] == "gemini" and ai.usable(self.app, a) and (p := ai.provider(self.app, a)).films), None)

    async def _gem(self, gem, f, say):
        """请 Gemini 从头看一遍。返回笔记和值得截图的时间点；交不到它手里就返回 None。"""
        from .. import context
        part, dur = await gem.film(f, self, say), f.get("dur") or 0
        for last in (False, True):
            if not part:
                return None
            say("正在看原片")
            ask = context.Ask("你是一位细致的视频记录员。")
            ask.add("user", [{"t": "video", "file": f, **part}, context.text(NOTES.format(n=25 if dur and dur <= 300 else 50 if dur <= 1800 else 90))])
            try:
                text = (await gem.reply(ask)).text
                break
            except Again:
                if last:
                    raise Dead("看不了这个视频。", "bad")
                part = await gem.film(f, self, say)
        marks = [util.parse_clock(m[1]) for ln in text.splitlines() if "◆" in ln and (m := re.search(r"\[?(\d{1,2}(?::\d{2}){1,2})\]?", ln))]
        marks = marks or [util.parse_clock(m) for m in re.findall(r"^\W*\[(\d{1,2}(?::\d{2}){1,2})\]", text, re.M)]
        return re.sub(r"\s*◆", "", text).strip(), marks

    async def _watch(self, f, d, me, say):
        from ..relay import QUICK, TooLong
        gem = self._seer()
        fetch = asyncio.create_task(self._quiet_film(f))            # 截图要用的那份，同时去取
        why, lack = None, {} if gem else {"lone": 1}
        try:
            mine = gem and gem.ai["id"] == me["id"]
            tell = say if mine else (lambda t: say("先等 Gemini 看完原片" if "看" in t else t))
            for n in range(3 if gem else 0):
                try:
                    if got := await self._gem(gem, f, tell):
                        return {"how": "gem", "text": got[0], "frames": await self._frames(await fetch, d, got[1], f), "at": now()}
                    break
                except Dead as e:
                    why = e.text
                    log.info("Gemini 没看成：%s %s", e.text, e.detail[:200])
                    break
                except TooLong as e:
                    why = "这个视频太长，一次看不完"
                    log.info("视频太长，改用字幕或听写：%s", str(e)[:200])
                    break
                except Flaky as e:
                    if mine:
                        raise                               # 轮到它自己说，外面会接着重试
                    log.info("Gemini 第 %d 次没接上：%s", n + 1, e.text)
                    why = "暂时没能看成原片"
                    if n == 2 or (e.after or 0) > 10:
                        lack = {"until": time.time() + (1 if QUICK else 600)}
                        break
                    await asyncio.sleep(.05 if QUICK else 2 + 4 * n)
            say("正在找字幕")
            rows = []
            if f.get("link"):
                try:
                    rows = await asyncio.to_thread(film.subtitles, f["link"], d)
                except Exception as e:
                    log.info("没有字幕：%s", str(e)[:200])
            how = "sub"
            path = await fetch
            if not rows and path and self.app.voice.ready:
                say("正在听写")
                rows, how = await self.app.voice.file(path), "asr"
            shots = await self._frames(path, d, [], f)
            if rows:
                return {"how": how, "text": film.script(rows)[:200_000], "frames": shots, "at": now(), **lack}
            if shots:
                return {"how": "pic", "text": "（没有取到字幕，也没有听出对白，只有截图。）", "frames": shots, "at": now(), **lack, **({} if self.app.voice.ready else {"deaf": 1})}
            return {"why": why or getattr(fetch, "why", None) or "没能取到这个视频"}
        finally:
            if not fetch.done():
                fetch.cancel()

    async def _quiet_film(self, f):
        """取不到就算了，只是没有截图。"""
        try:
            return await self.film(f)
        except (Dead, Flaky, FileNotFoundError) as e:
            asyncio.current_task().why = getattr(e, "text", None)
            return None

    async def _frames(self, path, d, marks, f, most=12):
        if not path:
            return []
        dur = f.get("dur") or (await asyncio.to_thread(film.probe, path)).get("dur") or 0
        marks = sorted({t for t in marks if not dur or t < dur})
        if len(marks) > most:
            marks = [marks[round(i * (len(marks) - 1) / (most - 1))] for i in range(most)]
        if not marks and dur:
            n = max(3, min(most, int(dur // 20) or 3))
            marks = [dur * (i + .5) / n for i in range(n)]
        (d / "frames").mkdir(exist_ok=True)
        gate = asyncio.Semaphore(4)

        async def one(t):
            async with gate:
                n = f"frames/{int(t * 10):06d}.jpg"
                try:
                    return (t, n) if await asyncio.to_thread(film.frame, path, t + .3, d / n) else None
                except Exception:
                    return None
        return [x for x in await asyncio.gather(*(one(t) for t in marks)) if x]

    # ---- 给界面取用
    async def serve(self, req):
        id, what = req.match_info["id"], req.match_info["what"]
        f = self.s.get("files", id)
        if not f or f.get("gone"):
            raise web.HTTPNotFound()
        d, head = self.dir(f), {"Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin"}
        if what == "notes":
            keep = d / "notes.json"
            o = json.loads(keep.read_text("utf-8")) if keep.exists() else {}
            return web.json_response({"how": o.get("how"), "text": o.get("text"), "frames": [t for t, _ in o.get("frames") or []], "film": 1 if f.get("link") and any(d.glob("film.*")) else 0}, dumps=dump)
        if what == "pages":
            return web.json_response({"pages": await self.leaves(f)}, headers={"Cache-Control": "no-store"})
        if what == "text":
            return web.json_response({"text": (await self.text(f))[:400_000]}, dumps=dump)
        if m := re.fullmatch(r"frame-(\d+)", what):
            o = json.loads((d / "notes.json").read_text("utf-8")) if (d / "notes.json").exists() else {}
            rows = o.get("frames") or []
            path, mime = d / rows[int(m[1])][1] if int(m[1]) < len(rows) else None, "image/jpeg"
        elif m := re.fullmatch(r"page-(\d+)", what):
            path, mime = await self.leaf(f, int(m[1])), "image/jpeg"
        elif what == "film" and f["kind"] == "video":
            path = await self.playable(f)
            mime = path and VIDEO_MIME.get(path.suffix.lower(), "video/mp4")
        elif what in ("thumb", "view", "poster"):
            path = {"thumb": d / "thumb.webp", "view": d / "view.jpg", "poster": d / "poster.jpg"}[what]
            mime = {"thumb": "image/webp"}.get(what, "image/jpeg")
            if what == "view" and not path.exists():
                path, mime = self.source(f), CLEAN.get(f.get("fmt"), "application/octet-stream")
        elif what == "raw" and not f.get("link"):
            path = self.source(f)
            mime = CLEAN.get(f.get("fmt")) if f["kind"] == "image" else "application/pdf" if f["kind"] == "pdf" else (mimetypes.guess_type(path.name)[0] if f["kind"] in ("video", "audio") else None)
            show = mime and req.query.get("dl") != "1"
            head["Content-Disposition"] = f"{'inline' if show else 'attachment'}; filename*=UTF-8''{urllib.parse.quote(f.get('name') or path.name)}"
            if f["kind"] == "pdf":
                head.pop("Content-Security-Policy")
        else:
            raise web.HTTPNotFound()
        if not path or not path.exists():
            raise web.HTTPNotFound()
        head["Content-Type"] = mime or "application/octet-stream"
        return web.FileResponse(path, headers=head)

    def tidy(self):
        """清掉传到一半、一周没人管的；删的时候正被占用、没删干净的也补上。"""
        for p in (config.MEDIA / ".up").iterdir():
            if p.stat().st_mtime < time.time() - 7 * 86400:
                p.unlink(missing_ok=True)
        for p in config.MEDIA.glob("*/~*"):                 # 断电之类留下的半成品
            if p.is_file() and p.stat().st_mtime < time.time() - 86400:
                p.unlink(missing_ok=True)
        for f in self.s.find("files", "gone=1"):
            if (d := self.dir(f)).parent == config.MEDIA and d.exists():
                shutil.rmtree(d, ignore_errors=True)
