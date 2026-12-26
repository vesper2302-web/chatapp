"""用 Tailscale 让自己的其他设备连回来。只在你自己的设备之间，不公开到网上。"""
import asyncio
import json
import logging
import os
import re
import shutil
import subprocess
import time

from .util import Oops

log = logging.getLogger("tail")


def exe():
    p = os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "Tailscale", "tailscale.exe")
    return os.environ.get("QUSHUI_TAILSCALE") or (p if os.path.exists(p) else shutil.which("tailscale"))


class Tail:
    def __init__(self, app):
        self.app = app
        self.dns = self.login = None          # 本机在专用网里的名字，和它属于谁
        self.run, self.port, self.need, self.bad, self.seen = None, None, None, None, 0

    async def _cli(self, *args, timeout=15):
        cmd = exe()
        cmd = [__import__("sys").executable, cmd] if cmd.endswith(".py") else [cmd]
        p = await asyncio.create_subprocess_exec(*cmd, *args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        out = b""
        try:
            async with asyncio.timeout(timeout):
                while chunk := await p.stdout.read(4096):
                    out += chunk
                    if m := re.search(rb"https://login\.tailscale\.com/\S+", out):       # 第一次用，要在网页上点一下同意
                        self.need = m[0].decode()
                        p.kill()
                        break
                await p.wait()
        except TimeoutError:
            p.kill()
        return p.returncode, out.decode("utf-8", "replace")

    def nudge(self):
        """有设备找上门却不认得：多半是 Tailscale 刚起来，或者改了名字。"""
        if time.monotonic() - self.seen > 4 and exe():
            self.app.spawn(self.look(), quiet=True)

    async def look(self):
        """看看装了没有、连上没有、有没有把曲水接进去。"""
        old, self.seen = self.state(), time.monotonic()
        if not exe():
            self.dns = self.login = self.run = self.port = None
        else:
            _, out = await self._cli("status", "--json")
            try:
                o = json.loads(out[out.index("{"):])
            except ValueError:
                return old                                  # 刚睡醒时常常不答话，先按原来的
            me = o.get("Self") or {}
            self.run = o.get("BackendState")
            self.dns = (me.get("DNSName") or "").rstrip(".").lower() or None
            self.login = ((o.get("User") or {}).get(str(me.get("UserID"))) or {}).get("LoginName")
            _, out = await self._cli("serve", "status", "--json")
            self.port = self._served(out, self.app.port)
            mine = json.loads(self.app.store.meta("tail") or "{}")
            if not self.port and mine and mine["to"] != self.app.port and self._served(out, mine["to"]) == mine["https"]:
                log.info("主机换了端口，把原来的转发指过来")
                await self._cli("serve", "--bg", f"--https={mine['https']}", f"http://127.0.0.1:{self.app.port}", timeout=30)
                _, out = await self._cli("serve", "status", "--json")
                self.port = self._served(out, self.app.port)
            if self.port and mine != (now := {"https": self.port, "to": self.app.port}):
                self.app.store.set_meta("tail", json.dumps(now))
        if self.state() != old:
            self.app.tell_sys()
        return self.state()

    @staticmethod
    def _served(out, to):
        """在哪个 https 端口上转到了本机的这个端口。"""
        try:
            web = json.loads(out[out.index("{"):]).get("Web") or {}
        except ValueError:
            return None
        for host, v in web.items():
            for path, h in (v.get("Handlers") or {}).items():
                if path == "/" and re.search(rf"(127\.0\.0\.1|localhost):{to}/?$", h.get("Proxy") or ""):
                    return int(host.rsplit(":", 1)[1])
        return None

    @property
    def url(self):
        return f"https://{self.dns}" + ("" if self.port == 443 else f":{self.port}") if self.dns and self.port else None

    def state(self):
        return {"has": 1 if exe() else 0, "run": self.run, "dns": self.dns, "url": self.url, "need": self.need, "bad": self.bad}

    async def on(self, a=None, req=None):
        await self.look()
        if not exe() or self.run != "Running" or not self.dns:
            raise Oops("先装好 Tailscale 并登录", "tail")
        self.need = self.bad = None
        if not self.port:
            _, out = await self._cli("serve", "status", "--json")
            used = set(re.findall(r'"[^"]+:(\d+)":\s*\{\s*"Handlers"', out))
            port = next((p for p in ("443", "8443", "10443") if p not in used), "8443")
            code, out = await self._cli("serve", "--bg", f"--https={port}", f"http://127.0.0.1:{self.app.port}", timeout=30)
            await self.look()
            if not self.port and not self.need:
                self.bad = out.strip()[-300:] or "没有接上"
                log.warning("serve 没成：%s %s", code, out[-400:])
        self.app.tell_sys()
        return self.state()

    async def off(self, a=None, req=None):
        if self.port:
            await self._cli("serve", f"--https={self.port}", "off")
        self.app.store.set_meta("tail", "{}")
        await self.look()
        return self.state()
