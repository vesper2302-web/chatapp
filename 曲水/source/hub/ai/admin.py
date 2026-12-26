"""调整每位 AI 的接入方式。密钥只进不出，界面只知道填过没有。"""
import logging
import time

from .. import util
from ..net import Dead, Flaky
from ..util import Oops, now
from . import VIAS, provider, usable
from .compat import Again, tidy_base

log = logging.getLogger("ai")
THINK = ("auto", "quick", "deep")


class Admin:
    def __init__(self, app):
        self.app, self.s = app, app.store

    def ops(self):
        return {"ai.set": self.set, "ai.key": self.key, "ai.join": self.join, "ai.new": self.new, "ai.del": self.drop, "ai.check": self.check,
                "ai.login": self.login, "ai.logout": self.logout, "ai.sort": self.sort}

    def row(self, id):
        a = self.s.get("ais", str(id))
        if not a or a.get("gone"):
            raise Oops("没有这位 AI", "gone", 404)
        return a

    def save(self, a):
        """顺手记下界面要知道的：哪种方式填过，现在能不能用。"""
        for via in VIAS[a["kind"]]:
            w = a["ways"].setdefault(via, {})
            if via == "plan":
                w["has"], w["who"] = (1 if self.app.chatgpt.signed(a["id"]) else None), self.app.chatgpt.who(a["id"])
            else:
                w["has"] = 1 if self.app.vault.get(f"{a['id']}.{via}") else None
            a["ways"][via] = {k: v for k, v in w.items() if v is not None}
        a["ok"] = 1 if usable(self.app, a) else 0
        old = self.s.get("ais", a["id"])
        if old is None or {k: v for k, v in old.items() if k != "rev"} != {k: v for k, v in a.items() if k != "rev"}:
            with self.s.tx():
                self.s.put("ais", a)
        return a

    def refresh(self):
        for a in self.s.find("ais", "gone=0"):
            self.save(a)

    @staticmethod
    def safe(req):
        if req["who"][0] == "lan":
            raise Oops("同一个 Wi-Fi 下的连接没有加密，密钥请在主机上填", "local", 403)

    # ---- 动作
    def set(self, a, req):
        r = self.row(a["ai"])
        if a.get("via"):
            if a["via"] not in VIAS[r["kind"]]:
                raise Oops("没有这种接入方式")
            r["via"] = a["via"]
        if "model" in a:
            r["ways"].setdefault(r["via"], {})["model"] = str(a["model"] or "").strip()[:200] or None
        if a.get("think") in THINK:
            r["think"] = a["think"]
        if a.get("name") and r["kind"] == "compat":
            self._rename(r, str(a["name"]).strip()[:30])
        self.save(r)
        return {}

    def _rename(self, r, name):
        if not name or name == r["name"]:
            return
        if any(x["name"].lower() == name.lower() for x in self.s.find("ais", "gone=0") if x["id"] != r["id"]):
            raise Oops("已经有一位叫这个名字了")
        r["name"] = name
        with self.s.tx():
            self.s.put("ais", r)
            for c in self.s.find("convs", "gone=0"):
                if r["id"] in c["members"] and (c["kind"] == "dm" or c.get("auto") == 1):       # 2 是按话题起的
                    self.s.put("convs", {**c, "name": self.app.chat.names(c["members"])})

    def key(self, a, req):
        self.safe(req)
        r, via = self.row(a["ai"]), a.get("via") or "key"
        if via not in VIAS[r["kind"]] or via == "plan":
            raise Oops("没有这种接入方式")
        w = r["ways"].setdefault(via, {})
        if via == "compat" and "base" in a:
            base = tidy_base(a["base"])
            if base != w.get("base"):
                w.pop("models", None)
            w["base"] = base
            if not base:
                raise Oops("还没有填地址")
        if "model" in a:
            w["model"] = str(a["model"] or "").strip()[:200] or None
        if "key" in a:
            k = "".join(str(a["key"] or "").split())
            if len(k) > 1000 or any(ord(c) > 126 for c in k):
                raise Oops("这不像一个密钥")
            self.app.vault.set(f"{r['id']}.{via}", k or None)
            if not k and via != "compat":
                w.pop("models", None)
        r["via"] = via
        self.save(r)
        return {}

    async def join(self, a, req):
        """界面上的“接入”：先拿它试一次，明显不对就不留，原来的照旧。"""
        self.safe(req)
        r, via, k = self.row(a["ai"]), a.get("via") or "key", "".join(str(a.get("key") or "").split())
        if k and via in VIAS[r["kind"]] and via != "plan" and k.isascii():
            way = {**r["ways"].get(via, {}), **({"base": tidy_base(a["base"])} if a.get("base") else {})}
            p = provider(self.app, {**r, "via": via, "ways": {**r["ways"], via: way}})
            p.draft = k
            try:
                await p.models()
            except Dead as e:
                if e.code == "key":
                    return {"bad": e.text.rstrip("。"), "code": "key", "why": (e.detail or "")[:300]}
            except Flaky:
                pass
        self.key(a, req)
        return await self.check(a, req)

    def new(self, a, req):
        self.safe(req)
        name = str(a.get("name") or "").strip()[:30]
        if not name:
            raise Oops("给它起个名字")
        if any(x["name"].lower() == name.lower() for x in self.s.find("ais", "gone=0")):
            raise Oops("已经有一位叫这个名字了")
        id = a.get("ai") or util.uid("a")
        rows = self.s.find("ais", "gone=0")
        r = {"id": id, "sort": max([x["sort"] for x in rows] + [0]) + 1, "name": name, "from": "兼容接口", "glyph": "any", "hue": len(rows) % 6, "kind": "compat", "via": "compat", "ways": {"compat": {}}, "think": "auto", "_": {}}
        with self.s.tx():                                   # 地址或密钥不像样，就当没加过
            self.s.put("ais", r)
            self.key({"ai": id, "via": "compat", "base": a.get("base") or "", "key": a.get("key") or "", "model": a.get("model") or ""}, req)
        self.app.chat.new_conv({"members": [id]})
        return {"ai": id}

    def drop(self, a, req):
        """自己加的才能去掉。说过的话还留着。"""
        r = self.row(a["ai"])
        if r["kind"] != "compat":
            raise Oops("这位不能去掉，不用的时候让他空着就行")
        t = now()
        with self.s.tx():
            self.s.put("ais", {**r, "gone": 1})
            for c in self.s.find("convs", "gone=0"):
                if r["id"] not in c["members"]:
                    continue
                left = [i for i in c["members"] if i != r["id"]]
                if c["kind"] == "dm" or not left:
                    self.s.put("convs", {**c, "gone": 1})
                else:
                    self.s.put("convs", {**c, "members": left, "seats": [i for i in c["seats"] if i != r["id"]], "touched": c["touched"] or t})
        self.app.vault.set(f"{r['id']}.compat", None)
        return {}

    def sort(self, a, req):
        with self.s.tx():
            for i, id in enumerate(a["order"]):
                self.s.put("ais", {**self.row(id), "sort": i})
        return {}

    async def check(self, a, req):
        """取一次模型列表，再请它说一句话。都成了才算接上。"""
        from ..context import Ask, text
        r = self.row(a["ai"])
        p = provider(self.app, r)
        t0 = time.monotonic()
        try:
            if p.via == "compat" and not p.base:
                raise Dead("还没有填地址。", "none")
            if p.via == "plan" or p.secret or p.via == "compat":
                rows = await p.models()
                if rows:
                    r = self.row(a["ai"])
                    w = r["ways"].setdefault(p.via, {})
                    w.update(models=rows, at=now(), **({"base": p.way["base"]} if p.way.get("base") else {}))
                    if w.get("model") and w["model"] not in {m["id"] for m in rows} and p.via != "compat":
                        w["model"] = None
                    self.save(r)
                    p = provider(self.app, r)
            p.ready()
            if a.get("say", 1):
                p.ai = {**p.ai, "think": "quick"}
                ask = Ask("只按要求回答，不要多说。")
                ask.add("user", [text("请只回复两个字：在的")])
                for last in (False, True):
                    try:
                        out = await p.reply(ask)
                        break
                    except Again:
                        if last:
                            raise Dead("没有接受这次请求。", "bad")
                    except Flaky:
                        if last:
                            raise
                return {"model": out.model or p.model, "said": out.text.strip()[:40], "ms": int((time.monotonic() - t0) * 1000)}
            return {"model": p.model}
        except (Dead, Flaky) as e:
            log.info("%s 没接上：%s %s", r["name"], e.text, getattr(e, "detail", "")[:300])
            t = e.text.replace("，先跳过了", "").rstrip("。")
            return {"bad": t, "code": getattr(e, "code", "net"), "why": (getattr(e, "detail", "") or "")[:300]}

    def login(self, a, req):
        if req["who"][0] != "local":
            raise Oops("要在主机上登录：登录页会在那台电脑的浏览器里打开", "local", 403)
        r = self.row(a["ai"])
        url = self.app.chatgpt.begin(r["id"])
        if not a.get("quiet"):
            from ..desk import open_url
            open_url(url)
        r["via"] = "plan"
        self.save(r)
        return {"url": url}

    async def logout(self, a, req):
        r = self.row(a["ai"])
        ok = await self.app.chatgpt.sign_out(r["id"])
        r = self.row(a["ai"])
        r["ways"].get("plan", {}).pop("models", None)
        self.save(r)
        return {} if ok else {"say": "已经在本机退出。对方暂时没有回应，可以到 ChatGPT 的设置里确认一下"}
