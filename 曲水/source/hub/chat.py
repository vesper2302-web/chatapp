"""会话里的各种动作。每个动作在一个事务里完成，变化自动推给所有设备。"""
import json
import logging

from aiohttp import web

from . import util
from .db import dump, public
from .util import Oops, now, uid

log = logging.getLogger("chat")
KIND_WORD = {"image": "图片", "video": "视频", "link": "链接"}


class Chat:
    def __init__(self, app):
        self.app, self.s = app, app.store

    # ---- 基础
    def conv(self, id, dead=False):
        c = self.s.get("convs", id)
        if not c or (c.get("gone") and not dead):
            raise Oops("这个聊天已经不在了", "gone", 404)
        return c

    def names(self, ids):
        return "、".join((self.s.get("ais", i) or {}).get("name", "?") for i in ids)

    def seed(self):
        """第一次启动：三位 AI，各一个私聊，再加一个三人的群聊。"""
        if self.s.meta("seeded"):
            return
        from .ai import PRESETS
        t = now()
        with self.s.tx():
            for i, (id, p) in enumerate(PRESETS.items()):
                self.s.put("ais", {"id": id, "sort": i, "_": {}, **json.loads(json.dumps(p))})
            ids = list(PRESETS)
            for i, id in enumerate(reversed(ids)):
                self.s.put("convs", {"id": "dm-" + id, "kind": "dm", "name": PRESETS[id]["name"], "members": [id], "seats": [id], "at": t, "touched": t + i, "unread": 0})
            self.s.put("convs", {"id": uid("c"), "kind": "group", "name": self.names(ids), "auto": 1, "members": ids, "seats": ids, "at": t, "touched": t + 9, "unread": 0})
            self.s.set_meta("seeded", 1)

    def gist(self, c):
        """列表里那一行：最后一句是谁说的，说了什么。"""
        r = self.s.find("msgs", "conv=? AND gone=0 AND json_extract(body,'$.state')='ok' AND json_extract(body,'$.by')!='topic'", (c["id"],), "ORDER BY json_extract(body,'$.done') DESC, seq DESC LIMIT 1")
        if not r:
            c["last"] = None
            return c
        m = r[0]
        t = util.plain(m["text"], 80)
        if not t and m.get("files"):
            f = self.s.get("files", m["files"][0]) or {}
            t = f.get("title") or (f.get("name") if f.get("kind") not in KIND_WORD else KIND_WORD[f["kind"]]) or "文件"
        c["last"] = {"by": m["by"], "text": t, "at": m.get("done") or m["at"]}
        return c

    # ---- 发话
    def send(self, a):
        c = self.conv(a["conv"], dead=True)
        if self.s.get("msgs", a["msg"]):
            return {}
        text = str(a.get("text") or "").strip()[:200_000]
        files = []
        for f in a.get("files") or []:
            row = self.s.get("files", f)
            if not row or row.get("gone"):
                raise Oops("有文件已经不在了，请重新添加" if row else "有文件还没传完", "files", 409)
            files.append(row)
        have = {f.get("link") for f in files}
        for u in dict.fromkeys(util.LINK.findall(text)):
            known = util.FILM.search(u)
            if u not in have and len(files) < 20 and (known or self.app.reader.may(u)):
                files.append(self.s.get("files", self.app.reader.link({"url": u, "maybe": not known})["file"]))
        if files and util.LINK.fullmatch(text) and any(f.get("link") == text and not f.get("maybe") for f in files):
            text = ""                                       # 只发了一条链接：卡片就是它
        if not text and not files:
            raise Oops("还没有写内容")
        order = [x for x in dict.fromkeys(a.get("order") if isinstance(a.get("order"), list) else self.lit(c)) if x in c["members"]]
        self.app.relay.cancel(c["id"])
        c = self.conv(a["conv"], dead=True)
        t = now()
        with self.s.tx():
            for m in self.s.find("msgs", "conv=? AND gone=0 AND json_extract(body,'$.state')='skip'", (c["id"],)):
                self.s.put("msgs", {**m, "gone": 1, "_": {**m["_"], "at": t}})
            q = a.get("quote") or None
            m = {"id": a["msg"], "conv": c["id"], "round": a["msg"], "seq": self.s.next_seq(), "by": "me", "state": "ok", "text": text,
                 "files": [f["id"] for f in files] or None, "quote": {"by": str(q.get("by")), "text": str(q.get("text"))[:2000], "id": q.get("id")} if q else None,
                 "at": t, "done": t, "_": {}}
            self.s.put("msgs", m)
            for f in files:
                self.s.put("files", {**f, "conv": c["id"], "gone": 0, "_": {k: v for k, v in f["_"].items() if k != "back"}})
            c.update(gone=0, touched=t, seats=self.settle(c, order) if len(c["members"]) > 1 else c["seats"], unread=0, job={"round": m["id"], "order": order} if order else None)
            self.s.put("convs", self.gist(c))
        if order:
            self.app.relay.start(c["id"], m["id"], order)
        return {}

    def ok(self, id):
        return bool((self.s.get("ais", id) or {}).get("ok"))

    def lit(self, c):
        """这次默认请谁：座位上已经接入的几位。一位都没接，就让第一位来说明情况。"""
        return [i for i in c["seats"] if self.ok(i)] or c["seats"][:1]

    def settle(self, c, order):
        """还没接入的几位，原来坐哪还坐哪，接上以后自然亮起来。"""
        seats = list(order)
        for i, id in enumerate(c["seats"]):
            if id not in seats and not self.ok(id):
                seats.insert(min(i, len(seats)), id)
        return seats

    def redo(self, a):
        m = self.s.get("msgs", a["msg"])
        if not m or m.get("gone") or m["by"] in ("me", "topic") or m["state"] == "wait":
            raise Oops("这条已经不在了", "gone", 404)
        c = self.conv(m["conv"])
        if self.app.relay.busy(c["id"]):
            raise Oops("等这一轮说完再重来", "busy", 409)
        keep = {k: m.get(k) for k in ("state", "text", "note", "err", "model", "done")}
        with self.s.tx():
            m = {k: v for k, v in m.items() if k not in ("note", "err")}
            m.update(state="wait", text="", label="正在想" if keep["state"] == "skip" else "重新想一遍")
            m["_"] = {**m["_"], "prev": keep}
            self.s.put("msgs", m)
            c["job"] = {"round": m["round"], "order": [m["by"]], "redo": m["id"]}
            self.s.put("convs", c)
        self.app.relay.start(c["id"], m["round"], [m["by"]], redo=m["id"])
        return {}

    def stop(self, a):
        self.app.relay.cancel(a["conv"])
        return {}

    def topic(self, a):
        c = self.conv(a["conv"])
        last = self.s.find("msgs", "conv=? AND gone=0", (c["id"],), "ORDER BY seq DESC LIMIT 1")
        if not last or last[0]["by"] == "topic":
            return {}
        self.app.relay.cancel(c["id"])
        id = a.get("msg") or uid("m")
        with self.s.tx():
            self.s.put("msgs", {"id": id, "conv": c["id"], "round": id, "seq": self.s.next_seq(), "by": "topic", "state": "ok", "text": "", "at": now(), "_": {}})
        return {"msg": id}

    # ---- 删除、撤回、反悔
    def _drop(self, rows):
        t = now()
        with self.s.tx():
            for m in rows:
                self.s.put("msgs", {**m, "gone": 1, "_": {**m["_"], "at": t}})
            for id in {m["conv"] for m in rows}:
                c = self.s.get("convs", id)
                if c:
                    self.s.put("convs", self.gist(c))
        return [m["id"] for m in rows]

    def delete(self, a):
        rows = [m for i in a["msgs"] if (m := self.s.get("msgs", i)) and not m.get("gone")]
        for m in rows:
            job = self.app.relay.jobs.get(m["conv"])
            if job and (m["state"] == "wait" or (m["by"] == "me" and job.round == m["id"])):
                self.app.relay.cancel(m["conv"])
        rows = [m for r in rows if (m := self.s.get("msgs", r["id"])) and not m.get("gone")]
        return {"undo": self._drop(rows)}

    def recall(self, a):
        m = self.s.get("msgs", a["msg"])
        if not m or m.get("gone") or m["by"] != "me":
            raise Oops("这条已经不在了", "gone", 404)
        job = self.app.relay.jobs.get(m["conv"])
        if job and job.round == m["id"]:
            self.app.relay.cancel(m["conv"])
        rows = self.s.find("msgs", "round=? AND gone=0", (m["id"],))
        files = [public(f) for i in m.get("files") or [] if (f := self.s.get("files", i))]
        with self.s.tx():
            undo = self._drop(rows)
            for i in m.get("files") or []:
                if f := self.s.get("files", i):
                    self.s.put("files", {**f, "_": {**f["_"], "back": now()}})
        return {"undo": undo, "text": m["text"], "files": files, "quote": m.get("quote")}

    def undelete(self, a):
        rows = [m for i in a["msgs"] if (m := self.s.get("msgs", i)) and m.get("gone") and not m["_"].get("wiped")]
        if not rows:
            raise Oops("过了可以反悔的时间", "late", 410)
        with self.s.tx():
            for m in rows:
                m["_"].pop("at", None)
                self.s.put("msgs", {**m, "gone": 0})
                for f in m.get("files") or []:
                    if row := self.s.get("files", f):
                        row["_"].pop("back", None)
                        self.s.put("files", row)
            for id in {m["conv"] for m in rows}:
                c = self.s.get("convs", id)
                if c:
                    self.s.put("convs", self.gist({**c, "gone": 0}))
        return {}

    def sweep(self):
        """过了反悔期，清掉正文、文件和交给供应商的副本。"""
        edge = now() - self.app.undo_keep * 1000
        rows = [m for m in self.s.find("msgs", "gone=1 AND (text!='' OR json_extract(priv,'$.wiped') IS NULL)") if m["_"].get("at", 0) < edge]
        maybe = {f for m in rows for f in m.get("files") or []}
        with self.s.tx():
            for m in rows:
                bare = {k: m[k] for k in ("id", "conv", "round", "seq", "by", "state")}
                self.s.put("msgs", {**bare, "text": "", "gone": 1, "_": {"wiped": 1}})
        used = {f for m in self.s.find("msgs", "json_extract(body,'$.files') IS NOT NULL") for f in m.get("files") or []}

        def idle(f):
            """随消息删掉的马上清；传了没发、撤回来没再发的，草稿里可能还留着，放一周。"""
            back = f["_"].get("back", 0)
            return max(f.get("at", 0), back) < now() - 7 * 864e5 or f["id"] in maybe and not back
        stale = [f for f in self.s.find("files", "gone=0") if f["id"] not in used and idle(f)]
        for f in stale:
            self.app.reader.discard(f)
        with self.s.tx():
            for f in stale:
                self.s.put("files", {"id": f["id"], "conv": f.get("conv"), "gone": 1, "_": {}})

    # ---- 会话
    def new_conv(self, a):
        ids = [i for i in dict.fromkeys(a.get("members") or []) if (x := self.s.get("ais", i)) and not x.get("gone")]
        if not ids:
            raise Oops("还没有选人")
        t = now()
        if len(ids) == 1:
            c = self.s.get("convs", "dm-" + ids[0])
            if not c or c.get("gone"):
                with self.s.tx():
                    self.s.put("convs", self.gist({**(c or {}), "id": "dm-" + ids[0], "kind": "dm", "name": self.names(ids), "members": ids, "seats": ids, "at": t, "touched": t, "unread": 0, "gone": 0}))
            return {"conv": "dm-" + ids[0]}
        id, name = a.get("conv") or uid("c"), str(a.get("name") or "").strip()[:60]
        if not self.s.get("convs", id):
            with self.s.tx():
                self.s.put("convs", {"id": id, "kind": "group", "name": name or self.names(ids), "auto": 0 if name else 1, "members": ids, "seats": ids, "at": t, "touched": t, "unread": 0})
        return {"conv": id}

    def set_conv(self, a):
        c = self.conv(a["conv"])
        if "name" in a and c["kind"] == "group":
            n = str(a["name"]).strip()[:60]
            c.update(name=n or self.names(c["members"]), auto=0 if n else 1)
        if "members" in a and c["kind"] == "group":
            ids = [i for i in dict.fromkeys(a["members"]) if (x := self.s.get("ais", i)) and not x.get("gone")]
            if len(ids) < 2:
                raise Oops("群聊至少要两位")
            was = self.names(c["members"])
            c["seats"] = [i for i in c["seats"] if i in ids] + [i for i in ids if i not in c["members"]]
            c["members"] = ids
            if c["name"] == was:
                c["name"] = self.names(ids)
        for k in ("pin", "mute"):
            if k in a:
                c[k] = 1 if a[k] else 0
        with self.s.tx():
            self.s.put("convs", c)
        return {}

    def seats(self, a):
        c = self.conv(a["conv"])
        order = [i for i in dict.fromkeys(a.get("order") or []) if i in c["members"]]
        if order != c["seats"]:
            with self.s.tx():
                self.s.put("convs", {**c, "seats": order})
        return {}

    def drop_conv(self, a):
        c = self.conv(a["conv"])
        self.app.relay.cancel(c["id"])
        ids = self._drop(self.s.find("msgs", "conv=? AND gone=0", (c["id"],)))
        with self.s.tx():
            self.s.put("convs", {**self.s.get("convs", c["id"]), "gone": 1})
        return {"undo": ids}

    def undrop_conv(self, a):
        c = self.conv(a["conv"], dead=True)
        with self.s.tx():
            self.s.put("convs", {**c, "gone": 0})
        if a.get("msgs"):
            self.undelete(a)
        return {}

    def read(self, conv):
        c = self.s.get("convs", conv)
        if c and c.get("unread"):
            with self.s.tx():
                self.s.put("convs", {**c, "unread": 0})

    # ---- 入口
    async def do(self, req):
        try:
            a = await req.json()
            op, id = a["op"], str(a.get("id") or "")
        except Exception:
            raise Oops("看不懂这条命令")
        if id and (old := self.s.seen(id)) is not None:
            return web.json_response(old, dumps=dump)
        fn = {
            "send": self.send, "redo": self.redo, "stop": self.stop, "topic": self.topic,
            "del": self.delete, "undel": self.undelete, "recall": self.recall,
            "conv.new": self.new_conv, "conv.set": self.set_conv, "conv.del": self.drop_conv, "conv.undel": self.undrop_conv,
            "seats": self.seats, "read": lambda a: self.read(a["conv"]) or {},
        }.get(op) or self.app.ops.get(op)
        if not fn:
            raise Oops("没有这个命令", "op", 404)
        try:
            res = fn(a) if op not in self.app.ops else fn(a, req)
            if hasattr(res, "__await__"):
                res = await res
        except KeyError as e:
            raise Oops(f"少了 {e}")
        res = {"ok": 1, **(res or {})}
        if id and op not in ("ai.check", "pair", "ai.login"):
            self.s.remember(id, {"ok": 1, "undo": res["undo"]} if op == "recall" else res)      # 撤回的话不另外留底
        return web.json_response(res, dumps=dump)
