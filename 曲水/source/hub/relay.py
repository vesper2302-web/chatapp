"""杯子依次传。每个会话同一时刻只有一个任务，一位说完再轮到下一位。"""
import asyncio
import logging
import os
import random
import time

from . import ai as ais
from . import context
from .ai.compat import Again
from .net import BROKEN, Dead, Flaky, reason
from .util import now, uid

log = logging.getLogger("relay")
QUICK = os.environ.get("QUSHUI_QUICK") == "1"           # 测试时缩短等待
WAITS = [.05, .1, .1, .1] if QUICK else [1, 2, 4, 8, 15, 25, 30]
PATIENCE, BRIEF = (3, 1) if QUICK else (170, 40)        # 一位最多为断线等这么久（秒）；后面还有人等着说，就短一些


class Job:
    def __init__(self, conv, round, order, redo):
        self.conv, self.round, self.order, self.redo = conv, round, order, redo
        self.task = None


class TooLong(Exception):
    """上下文超了，减半再来。"""


class Relay:
    def __init__(self, app):
        self.app, self.s, self.jobs = app, app.store, {}

    def busy(self, conv):
        return conv in self.jobs

    def start(self, conv, round, order, redo=None):
        job = Job(conv, round, order, redo)
        self.jobs[conv] = job
        job.task = asyncio.create_task(self._run(job))
        return job

    def cancel(self, conv):
        """停下。没说完的占位去掉；重来到一半的，把原来的回答放回去。"""
        job = self.jobs.pop(conv, None)
        if job and job.task:
            job.task.cancel()
        self._tidy(conv)

    def _waiting(self, conv):
        return self.s.find("msgs", "conv=? AND gone=0 AND json_extract(body,'$.state')='wait'", (conv,))

    def _tidy(self, conv):
        rows, c = self._waiting(conv), self.s.get("convs", conv)
        if not rows and not (c and c.get("job")):
            return
        with self.s.tx():
            for m in rows:
                prev = m["_"].pop("prev", None)
                if prev:
                    m.update(prev, label=None)
                    self.s.put("msgs", m)
                else:
                    self.s.put("msgs", {**m, "gone": 1, "text": "", "_": {"wiped": 1}})
            if c and c.get("job"):
                self.s.put("convs", {**c, "job": None})

    def resume(self):
        """主机重启后，把没说完的接着说完。太久以前的就算了。"""
        for c in self.s.find("convs", "gone=0 AND json_extract(body,'$.job') IS NOT NULL"):
            j, fresh = c["job"], c["touched"] > now() - 12 * 3600e3
            if j.get("redo") or not fresh:
                self._tidy(c["id"])
                continue
            self._tidy(c["id"])
            with self.s.tx():
                self.s.put("convs", {**self.s.get("convs", c["id"]), "job": j})
            self.start(c["id"], j["round"], j["order"])

    async def close(self):
        """主机要停：任务留在库里，下次接着来。"""
        jobs, self.jobs = list(self.jobs.values()), {}
        for j in jobs:
            j.task.cancel()
        await asyncio.gather(*(j.task for j in jobs), return_exceptions=True)

    # ---- 一轮
    async def _run(self, job):
        landed = []
        try:
            for id in job.order:
                a = self.s.get("ais", id)
                if not a or a.get("gone"):
                    continue
                if job.redo:
                    m = self.s.get("msgs", job.redo)
                else:
                    if self.s.find("msgs", "round=? AND gone=0 AND json_extract(body,'$.by')=? AND json_extract(body,'$.state')!='wait'", (job.round, id)):
                        continue
                    m = self._seat(job, a)
                if await self._speak(job, m, a):
                    landed.append(m["id"])
                await asyncio.sleep(0 if QUICK else .35)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("接力出错")
        if self.jobs.get(job.conv) is job:
            del self.jobs[job.conv]
            self._tidy(job.conv)
            self.app.after_round(job, landed)

    def _seat(self, job, a):
        c, me = self.s.get("convs", job.conv), self.s.get("msgs", job.round)
        spoke = [self.s.get("ais", m["by"])["name"] for m in self.s.find("msgs", "round=? AND gone=0 AND json_extract(body,'$.state')='ok'", (job.round,), "ORDER BY seq") if m["by"] not in ("me", "topic")]
        kinds = {f["kind"] for i in (me or {}).get("files") or [] if (f := self.s.get("files", i))}
        if spoke:
            label = f"读完{'前面几位' if len(spoke) > 1 else ' ' + spoke[0] + ' '}的话，正在想"
        elif "video" in kinds:
            label = "正在看原片" if a["kind"] == "gemini" else "先看看视频"
        elif kinds - {"image"}:
            label = "正在读文件"
        elif "image" in kinds:
            label = "正在看图"
        else:
            label = "正在想"
        m = {"id": uid("m"), "conv": job.conv, "round": job.round, "seq": self.s.next_seq(), "by": a["id"], "state": "wait", "text": "", "label": label, "at": now(), "_": {}}
        with self.s.tx():
            self.s.put("msgs", m)
        return m

    def _live(self, job, id):
        m = self.s.get("msgs", id)
        return m if m and not m.get("gone") and m["state"] == "wait" and self.jobs.get(job.conv) is job else None

    def _label(self, job, id, text):
        m = self._live(job, id)
        if m and m.get("label") != text:
            with self.s.tx():
                self.s.put("msgs", {**m, "label": text})

    async def _speak(self, job, m, a):
        say, first = (lambda t: self._label(job, m["id"], t)), m["label"]
        t0, tries, turns, scale, err = None, 0, 0, 1.0, None
        rest = job.order[job.order.index(a["id"]) + 1:] if a["id"] in job.order and not job.redo else []
        patience = BRIEF if any(ais.usable(self.app, x) for i in rest if (x := self.s.get("ais", i)) and not x.get("gone")) else PATIENCE
        while True:
            try:
                p = ais.provider(self.app, a)
                p.ready()
                ask = await context.build(self.app, p, self.s.get("convs", job.conv), m, say, scale)
                if tries:
                    say("接上了，正在想")
                out = await p.reply(ask)
                if not out.text.strip():
                    raise Flaky("空的回答")
                return self._land(job, m["id"], out, ask)
            except TooLong:
                scale *= .45
                if scale < .05:
                    err = Dead("聊得太长了，开个新话题再问它。", "long")
                    break
                continue
            except Again:
                turns += 1
                if turns > 3:
                    err = Dead("这次没接上，先跳过了。", "bad")
                    break
                continue
            except Dead as e:
                err = e
                break
            except (Flaky, *BROKEN) as e:
                e = e if isinstance(e, Flaky) else Flaky(reason(e))
                wait = WAITS[min(tries, len(WAITS) - 1)] * random.uniform(.8, 1.2)
                if e.after:
                    wait = max(wait, min(e.after, 60))
                tries, t0 = tries + 1, t0 or time.monotonic()               # 从第一次断线算起，想了多久不算
                log.warning("%s 第 %d 次没接上：%s", a["name"], tries, e.text)
                if tries >= (4 if QUICK else 9) or time.monotonic() - t0 + wait > patience:
                    err = getattr(e, "last", None) or Dead("这次没接上，先跳过了。", "net", e.text)
                    break
                say("线路断了一下，正在重连")
                await asyncio.sleep(wait)
                a = self.s.get("ais", a["id"]) or a
            except asyncio.CancelledError:
                raise
            except Exception as e:
                log.exception("%s 出错", a["name"])
                err = Dead("这次没接上，先跳过了。", "bug", repr(e))
                break
        log.info("%s 跳过：%s %s %s", a["name"], err.code, err.text, err.detail[:300])
        if x := self._live(job, m["id"]):
            prev = x["_"].pop("prev", None)
            kept = prev and prev["state"] == "ok"
            with self.s.tx():
                if kept:
                    x.update(prev, label=None)              # 重来失败，原来的回答还在
                else:
                    x.update(state="skip", label=None, err={"code": err.code, "text": err.text, "why": err.detail[:300] or None}, done=now())
                self.s.put("msgs", x)
            if kept:
                self.app.sync.tell({"t": "say", "conv": job.conv, "text": f"{a['name']} {err.text.rstrip('。').replace('，先跳过了', '')}，原来的回答还在"})
        return False

    def _land(self, job, id, out, ask):
        m = self._live(job, id)
        if not m:
            return False
        c, t = self.s.get("convs", job.conv), now()
        m["_"].pop("prev", None)
        m.update(state="ok", label=None, err=None, text=out.text.strip(), note=out.note or ask.note, model=out.model, done=t)
        with self.s.tx():
            self.s.put("msgs", m)
            for f in ask.read:
                row = self.s.get("files", f)
                if row and m["by"] not in (row.get("read") or []):
                    self.s.put("files", {**row, "read": [*(row.get("read") or []), m["by"]]})
            c.update(touched=t)
            if not self.app.sync.watching(c["id"]):
                c["unread"] = (c.get("unread") or 0) + 1
            self.s.put("convs", self.app.chat.gist(c))
        return True
