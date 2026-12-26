import asyncio
import logging
import logging.handlers
import os
import sys
import warnings

from . import config, desk


def calm(loop, ctx):
    """对方突然断开时，Windows 上的 asyncio 会多报一句，不算毛病。"""
    if not isinstance(ctx.get("exception"), (ConnectionResetError, ConnectionAbortedError)):
        loop.default_exception_handler(ctx)


def main():
    config.ensure()
    os.chdir(config.DATA)                                   # 不占着程序目录，更新时才换得动
    h = logging.handlers.RotatingFileHandler(config.LOGS / "hub.log", maxBytes=2 << 20, backupCount=4, encoding="utf-8")
    out = [h] + ([logging.StreamHandler()] if config.DEV and sys.stderr else [])
    logging.basicConfig(level=logging.INFO, handlers=out, format="%(asctime)s %(levelname).1s %(name)s  %(message)s")
    for n in ("aiohttp.access", "PIL", "asyncio"):
        logging.getLogger(n).setLevel(logging.WARNING)
    if sys.stdout is None:                                  # pythonw 没有控制台，别让第三方库的 print 出错
        sys.stdout = sys.stderr = open(config.LOGS / "out.log", "a", encoding="utf-8", buffering=1)
    desk.use_parts()
    from aiohttp import web
    warnings.filterwarnings("ignore", category=web.NotAppKeyWarning)
    from .app import App

    async def go():
        asyncio.get_running_loop().set_exception_handler(calm)
        code = await App().run()
        logging.shutdown()
        os._exit(code)              # 该收的都收好了。正在取视频、转格式的线程不等，不然要卡上几分钟
    try:
        asyncio.run(go())
    except Exception:
        logging.getLogger("hub").exception("没能启动")
    logging.shutdown()
    sys.exit(1)


main()
