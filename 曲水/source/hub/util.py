"""零碎工具。"""
import re
import secrets
import time

LINK = re.compile(r"https?://[^\s<>\"'，。；、）)】」]+")
FILM = re.compile(
    r"(youtube\.com/(watch|shorts|live|embed)|youtu\.be/|bilibili\.com/(video|bangumi|festival)|b23\.tv/|douyin\.com/|vimeo\.com/\d|"
    r"xiaohongshu\.com/|xhslink\.com/|weixin\.qq\.com/sph|ixigua\.com/|tiktok\.com/|weibo\.com/tv|video\.weibo\.com|twitch\.tv/videos|"
    r"dailymotion\.com/video|\.(mp4|mov|webm|mkv|m3u8)(\?|$))", re.I)
YOUTUBE = re.compile(r"(?:youtube\.com/(?:watch\?(?:[^#\s]*&)?v=|shorts/|live/|embed/)|youtu\.be/)([\w-]{11})")


def now():
    return int(time.time() * 1000)


def uid(prefix=""):
    return prefix + secrets.token_hex(8)


def size_text(n):
    if n < 1024:
        return f"{n} B"
    if n < 1 << 20:
        return f"{round(n / 1024)} KB"
    if n < 1 << 30:
        return f"{n / (1 << 20):.1f} MB"
    return f"{n / (1 << 30):.2f} GB"


def clock(sec):
    sec = int(round(sec or 0))
    h, m, s = sec // 3600, sec // 60 % 60, sec % 60
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def parse_clock(t):
    n = 0
    for p in t.split(":"):
        n = n * 60 + int(p)
    return n


_MD = [
    (re.compile(r"```[^\n]*\n(.*?)(```|\Z)", re.S), r"\1"),
    (re.compile(r"!\[([^\]]*)\]\([^)]*\)"), r"\1"),
    (re.compile(r"\[([^\]]+)\]\([^)]*\)"), r"\1"),
    (re.compile(r"^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+", re.M), ""),
    (re.compile(r"^\s*\|?[\s:|-]+\|[\s:|-]*$", re.M), " "),
    (re.compile(r"\*\*|__|~~|`|\\[()\[\]]|\$\$"), ""),
    (re.compile(r"(?<!\w)[*_](?=\S)|(?<=\S)[*_](?!\w)"), ""),
    (re.compile(r"\s*\|\s*"), " "),
    (re.compile(r"\s+"), " "),
]


def plain(md, n=0):
    """把 Markdown 压成一行可读的文字。"""
    s = md if not n else md[: n * 6]
    for rx, to in _MD:
        s = rx.sub(to, s)
    s = s.strip()
    return s[: n - 1] + "…" if n and len(s) > n else s


class Oops(Exception):
    """给人看的错误。code 供界面决定下一步。"""

    def __init__(self, text, code="bad", status=400):
        super().__init__(text)
        self.text, self.code, self.status = text, code, status
