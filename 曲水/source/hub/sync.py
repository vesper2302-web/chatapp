"""把变化推给每台设备。设备报上自己的 rev，从那里往后补。"""
import asyncio
import json

from aiohttp import WSMsgType, web

from . import util
from .db import dump, public

TOP, DEEP = 40, 40      # 首次同步：最近多少个会话，每个会话多少条


class Client:
    def __init__(self, ws, who):
        self.ws, self.who = ws, who
        self.dev = who[1] or ""
        self.view, self.on = None, False
        self.out, self.wake = [], asyncio.Event()

    def send(self, o):
        self.out.append(o)
        self.wake.set()

    async def pump(self):
        while not self.ws.closed:
            await self.wake.wait()
            self.wake.clear()
            batch, self.out = self.out, []
            for text in squeeze(batch):
                await self.ws.send_str(text)


def squeeze(batch):
    """相邻的补丁合成一个，同一行只留最新的。"""
    acc = None
    for o in batch:
        if o.get("t") != "p":
            if acc:
                yield flat(acc)
                acc = None
            yield dump(o)
            continue
        acc = acc or {"rev": 0}
        acc["rev"] = o["rev"]
        for k, rows in o.items():
            if isinstance(rows, list):
                d = acc.setdefault(k, {})
                for r in rows:
                    d.pop(r["id"], None)
                    d[r["id"]] = r
    if acc:
        yield flat(acc)


def flat(acc):
    return dump({"t": "p", **{k: list(v.values()) if isinstance(v, dict) else v for k, v in acc.items()}})


class Sync:
    def __init__(self, app):
        self.app, self.clients = app, set()
        app.store.listeners.append(self.publish)

    def publish(self, pack, rev):
        for c in list(self.clients):
            c.send({"t": "p", "rev": rev, **pack})

    def tell(self, o, only=None):
        for c in list(self.clients):
            if only is None or only(c):
                c.send(o)

    def watching(self, conv):
        return any(c.on and c.view == conv for c in self.clients)

    # ---- 取数据
    def _with_files(self, msgs):
        ids = {f for m in msgs for f in m.get("files") or []}
        return [public(f) for i in ids if (f := self.app.store.get("files", i))]

    def page(self, conv, before=None, n=DEEP, until=None):
        """某个会话里 before 之前的一页，按整轮取。返回 (消息, low)。"""
        s = self.app.store
        cond, args = "conv=? AND gone=0", [conv]
        if before:
            cond, args = cond + " AND seq<?", args + [before]
        if until is not None:
            r = s.db.execute("SELECT MIN(seq) FROM (SELECT seq FROM msgs WHERE conv=? AND gone=0 AND id=round AND seq<=? ORDER BY seq DESC LIMIT 4)", (conv, until)).fetchone()
            rows = s.find("msgs", cond + " AND seq>=?", args + [r[0] or 0], "ORDER BY seq")
        else:
            rows = s.find("msgs", cond, args, f"ORDER BY seq DESC LIMIT {int(n)}")[::-1]
        if not rows:
            return [], 0
        first = rows[0]
        head = s.find("msgs", "conv=? AND gone=0 AND round=? AND seq<?", (conv, first["round"], first["seq"]), "ORDER BY seq")
        rows = head + rows
        more = s.db.execute("SELECT 1 FROM msgs WHERE conv=? AND gone=0 AND seq<? LIMIT 1", (conv, rows[0]["seq"])).fetchone()
        return rows, rows[0]["seq"] if more else 0

    def full(self):
        s = self.app.store
        convs = s.find("convs", "gone=0", tail="ORDER BY touched DESC")
        yield {"ais": [public(a) for a in s.find("ais")], "convs": [public(c) for c in convs]}
        msgs, low = [], {}
        for i, c in enumerate(convs):
            if i < TOP:
                rows, low[c["id"]] = self.page(c["id"])
                msgs += rows
            else:
                low[c["id"]] = s._seq + 1
            if i in (3, TOP - 1):
                yield {"msgs": [public(m) for m in msgs], "files": self._with_files(msgs), "low": low}
                msgs, low = [], {}
        yield {"msgs": [public(m) for m in msgs], "files": self._with_files(msgs), "low": low}

    def delta(self, since):
        s = self.app.store
        return {k: [public(r) for r in s.find(k, "rev>?", (since,), "ORDER BY rev")] for k in ("ais", "convs", "files", "msgs")}

    # ---- 连接
    async def ws(self, req):
        ws = web.WebSocketResponse(heartbeat=25, compress=True, max_msg_size=1 << 20)
        await ws.prepare(req)
        c = Client(ws, req["who"])
        pump = asyncio.create_task(c.pump())
        try:
            async for m in ws:
                if m.type != WSMsgType.TEXT:
                    continue
                try:
                    o = json.loads(m.data)
                except ValueError:
                    continue
                t = o.get("t")
                if t == "hi":
                    self.hello(c, o)
                elif t == "view":
                    c.view, c.on = o.get("conv"), bool(o.get("on"))
                    if c.on and c.view:
                        self.app.chat.read(c.view)
                elif t == "ping":
                    c.send({"t": "pong", "v": self.app.web.version})
        finally:
            self.clients.discard(c)
            pump.cancel()
        return ws

    def hello(self, c, o):
        s, since = self.app.store, int(o.get("since") or 0)
        c.dev = c.who[1] or str(o.get("dev") or "")[:40]
        c.view, c.on = o.get("conv"), bool(o.get("on"))
        c.send({"t": "hi", "hub": s.id, "v": self.app.web.version, "me": c.who[0], "sys": self.app.sys(), "key": self.app.device_key(c)})
        if o.get("hub") != s.id or since <= 0 or since > s.rev:
            for i, part in enumerate(self.full()):
                c.send({"t": "s", "full": 1 if i == 0 else 0, **part})
        else:
            c.send({"t": "s", **self.delta(since)})
        c.send({"t": "ok", "rev": s.rev})
        self.clients.add(c)
        if c.on and c.view:
            self.app.chat.read(c.view)

    async def close(self):
        await asyncio.gather(*(c.ws.close(code=1012) for c in list(self.clients)), return_exceptions=True)


async def history(req):
    app, q = req.app["hub"], req.query
    conv = q.get("conv", "")
    before = int(q["before"]) if q.get("before") else None
    until = int(q["until"]) if q.get("until") else None
    rows, low = app.sync.page(conv, before, n=60, until=until)
    return web.json_response({"msgs": [public(m) for m in rows], "files": app.sync._with_files(rows), "low": low}, dumps=dump)


async def search(req):
    app, q = req.app["hub"], req.query.get("q", "").strip()[:80]
    if not q:
        return web.json_response({"hits": []})
    esc = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    alive = {c["id"] for c in app.store.find("convs", "gone=0")}
    names = {f["id"]: f["name"] for f in app.store.find("files", "gone=0 AND body LIKE ? ESCAPE '\\'", (f"%{esc}%",), "LIMIT 60") if q.lower() in f.get("name", "").lower()}
    rows = app.store.find("msgs", "gone=0 AND text LIKE ? ESCAPE '\\'", (f"%{esc}%",), "ORDER BY seq DESC LIMIT 80")
    if names:
        have = {m["id"] for m in rows}
        for fid in names:
            rows += [m for m in app.store.find("msgs", "gone=0 AND body LIKE ?", (f'%"{fid}"%',), "LIMIT 3") if m["id"] not in have]
        rows.sort(key=lambda m: -m["seq"])
    hits = []
    for m in rows:
        if m["conv"] not in alive:
            continue
        t = util.plain(m["text"])
        i = t.lower().find(q.lower())
        if i < 0:
            t = next((names[f] for f in m.get("files") or [] if f in names), "") or t
            i = max(0, t.lower().find(q.lower()))
        a = max(0, i - 14)
        hits.append({"id": m["id"], "conv": m["conv"], "seq": m["seq"], "by": m["by"], "at": m["at"], "text": ("…" if a else "") + t[a:a + 90]})
    return web.json_response({"hits": hits[:60]}, dumps=dump)
