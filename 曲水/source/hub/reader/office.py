"""把 Word、PPT 转成 PDF，把老式 xls 转成 xlsx。靠本机的 Office，没有就算了。"""
import asyncio
import contextlib
import logging
import os
import pathlib
import subprocess
import winreg

log = logging.getLogger("office")
HERE = pathlib.Path(__file__).parent
PROG = {"word": "Word.Application", "ppt": "PowerPoint.Application", "excel": "Excel.Application"}
_lock, _jobs = None, {}


def has(kind):
    try:
        winreg.CloseKey(winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, PROG[kind] + "\\CLSID"))
        return True
    except OSError:
        return False


def _reap(pid):
    """这次自己拉起来的那个还没退，而且没有窗口开着，才结束它。"""
    if not pid.isdigit():
        return
    cmd = f"$p = Get-Process -Id {pid} -ErrorAction SilentlyContinue; if ($p) {{ [void]$p.WaitForExit(4000); $p.Refresh(); if (-not $p.HasExited -and $p.MainWindowHandle -eq 0) {{ $p.Kill() }} }}"
    subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd], capture_output=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)


async def convert(kind, src, out, timeout=120):
    """成功返回 out，不成返回 None。中途没人等了也让它转完：Office 停在半路会留下关不掉的进程。"""
    if out.exists():
        return out
    if not has(kind):
        return None
    t = _jobs.get(out)
    if not t:
        t = _jobs[out] = asyncio.create_task(_convert(kind, src, out, timeout))
        t.add_done_callback(lambda _: _jobs.pop(out, None))
    return await asyncio.shield(t)


async def _convert(kind, src, out, timeout):
    """一次只转一个。"""
    global _lock
    _lock = _lock or asyncio.Lock()
    async with _lock:
        tmp, pid = out.with_name("~" + out.name), out.with_name("~pid")
        pid.unlink(missing_ok=True)
        ps = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), r"System32\WindowsPowerShell\v1.0\powershell.exe")
        p = await asyncio.create_subprocess_exec(
            ps, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(HERE / "office.ps1"), "-Kind", kind, "-In", str(src), "-Out", str(tmp), "-PidFile", str(pid),
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            _, err = await asyncio.wait_for(p.communicate(), timeout)
        except asyncio.TimeoutError:
            p.kill()
            err = "超时".encode("gb18030")
        if pid.exists():
            await asyncio.to_thread(_reap, pid.read_text("utf-8-sig").strip())
        with contextlib.suppress(OSError):                  # 还被占着就留着，下次盖掉
            pid.unlink(missing_ok=True)
            if tmp.exists() and p.returncode == 0:
                os.replace(tmp, out)
                return out
            tmp.unlink(missing_ok=True)
        log.warning("%s 转换没成：%s", src.name, err[-400:].decode("gb18030", "replace").strip())
        return None
