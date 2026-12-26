"""拉起一台连着假 AI 的主机，用来看界面。改了 hub/ 里的代码会自己重启。

    python tests/show.py [端口] [bare]     bare：一位都不接入，用来看第一次打开的样子
"""
import asyncio
import sys

from kit import ROOT, Rig


def stamp():
    return max(f.stat().st_mtime for f in (ROOT / "hub").rglob("*.p*") if "__pycache__" not in f.parts)


async def main():
    r = Rig(quick=False)
    ports = [a for a in sys.argv[1:] if a.isdigit()]
    if ports:
        r.port = int(ports[0])
        r.base, r.env["QUSHUI_PORT"] = f"http://127.0.0.1:{r.port}", str(r.port)
    await r.start()
    if "bare" not in sys.argv:
        await r.keys()
    print(r.base, r.mock, r.data, flush=True)
    was = stamp()
    try:
        while True:
            await asyncio.sleep(1)
            if (t := stamp()) == was:
                continue
            was = t
            r.ph.terminate()
            r.ph.wait(10)
            while (r.data / 'hold').exists():        # 想让它多断一会儿，就放一个 hold 文件
                await asyncio.sleep(.2)
            r.up_hub()
            try:
                await r.ready()
                print("重启好了", flush=True)
            except RuntimeError as e:
                print(e, flush=True)
    finally:
        await r.stop()

asyncio.run(main())
