"""路径、版本、常量。"""
import json
import os
import pathlib
import platform

ROOT = pathlib.Path(__file__).resolve().parent.parent      # app/，里面是 hub/ 和 web/
BASE = ROOT.parent                                         # 安装目录
WEB = ROOT / "web"
DATA = pathlib.Path(os.environ.get("QUSHUI_DATA") or BASE / "data").resolve()
MODELS = pathlib.Path(os.environ.get("QUSHUI_MODELS") or BASE / "models").resolve()
MEDIA = DATA / "media"
LOGS = DATA / "logs"

PORT = int(os.environ.get("QUSHUI_PORT") or 8787)
LAN_PORT = int(os.environ.get("QUSHUI_LAN_PORT") or PORT + 1)
DEV = os.environ.get("QUSHUI_DEV") == "1"
HOST_NAME = platform.node() or "这台电脑"

try:
    VERSION = json.loads((ROOT / "version.json").read_text("utf-8"))["version"]
except Exception:
    VERSION = "0.0.0"

UNDO_KEEP = int(os.environ.get("QUSHUI_UNDO") or 30 * 60)   # 删除后多久内能反悔（秒）

# 供应商地址。测试时指向本地的模拟服务。
OPENAI = os.environ.get("QUSHUI_OPENAI") or "https://api.openai.com"
OPENAI_AUTH = os.environ.get("QUSHUI_OPENAI_AUTH") or "https://auth.openai.com"
GEMINI = os.environ.get("QUSHUI_GEMINI") or "https://generativelanguage.googleapis.com"
DEEPSEEK = os.environ.get("QUSHUI_DEEPSEEK") or "https://api.deepseek.com"


def ensure():
    for d in (DATA, MEDIA, LOGS):
        d.mkdir(parents=True, exist_ok=True)
