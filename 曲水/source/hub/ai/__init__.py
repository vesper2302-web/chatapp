"""几位 AI 和它们的接入方式。"""
from ..net import Dead

PRESETS = {
    "gpt": {"name": "GPT", "from": "OpenAI", "glyph": "gpt", "kind": "openai", "via": "plan", "ways": {}, "think": "auto"},
    "gem": {"name": "Gemini", "from": "Google", "glyph": "gem", "kind": "gemini", "via": "key", "ways": {}, "think": "auto"},
    "ds": {"name": "DeepSeek", "from": "深度求索", "glyph": "ds", "kind": "deepseek", "via": "key", "ways": {}, "think": "auto"},
}
VIAS = {"openai": ("plan", "key", "compat"), "gemini": ("key", "compat"), "deepseek": ("key", "compat"), "compat": ("compat",)}


def provider(app, a):
    from .compat import Compat
    from .deepseek import DeepSeek
    from .gemini import Gemini
    from .openai import OpenAI
    if a["via"] == "compat":
        return Compat(app, a)
    cls = {"openai": OpenAI, "gemini": Gemini, "deepseek": DeepSeek, "compat": Compat}[a["kind"]]
    return cls(app, a)


def usable(app, a):
    try:
        provider(app, a).ready()
        return True
    except Dead:
        return False
