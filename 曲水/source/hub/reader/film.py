"""视频：量长度、截画面、取下来、拿字幕。"""
import contextlib
import json
import logging
import os
import re
import subprocess
import time

from .. import util
from ..net import Dead

log = logging.getLogger("film")
QUIET = subprocess.CREATE_NO_WINDOW


def ffmpeg():
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


procs, over = set(), False


def run(*args, timeout=120, stop=None):
    if over:
        raise InterruptedError
    p = subprocess.Popen([ffmpeg(), "-hide_banner", "-nostdin", *map(str, args)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=QUIET)
    procs.add(p)
    t0 = time.monotonic()
    try:
        while True:
            try:
                out, err = p.communicate(timeout=.5 if stop else timeout)
                return subprocess.CompletedProcess(args, p.returncode, out, err)
            except subprocess.TimeoutExpired:
                if stop and stop.is_set():
                    raise InterruptedError from None
                if time.monotonic() - t0 > timeout:
                    raise
    finally:
        procs.discard(p)
        if p.poll() is None:
            p.kill()
            p.communicate()


def halt():
    """主机要收工了：正在转的都停掉，不留没人管的进程。"""
    global over
    over = True
    for p in list(procs):
        with contextlib.suppress(OSError):
            p.kill()


def probe(path):
    """长度（秒）、画面大小、有没有声音。"""
    s = run("-i", path, timeout=30).stderr.decode("utf-8", "replace")
    d = {}
    if m := re.search(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)", s):
        d["dur"] = round(int(m[1]) * 3600 + int(m[2]) * 60 + float(m[3]), 1)
    if m := re.search(r"Video:.*?\b(\d{2,5})x(\d{2,5})\b", s):
        w, h = int(m[1]), int(m[2])
        if re.search(r"rotation of -?(90|270)", s):
            w, h = h, w
        d.update(w=w, h=h)
    d["sound"] = bool(re.search(r"Stream #.*Audio:", s))
    return d


def frame(path, t, out, width=960):
    if not out.exists():
        tmp = out.with_name("~" + out.name)
        run("-ss", f"{max(0, t):.2f}", "-i", path, "-frames:v", "1", "-vf", f"scale='min({width},iw)':-2", "-q:v", "4", "-y", tmp, timeout=60)
        if not tmp.exists() or tmp.stat().st_size <= 500:
            tmp.unlink(missing_ok=True)
            return None
        os.replace(tmp, out)
    return out


def poster(path, out, dur=0):
    """封面：避开开头的黑场。"""
    for t in dict.fromkeys((min(8, (dur or 0) * .12), 1, 0)):
        if frame(path, t, out):
            return out
    return None


def pcm(path, at=0, n=600):
    """从 at 秒起的 n 秒声音，16k 单声道，给语音识别用。返回 float32 数组。"""
    import numpy as np
    r = run("-ss", at, "-t", n, "-i", path, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-", timeout=300)
    return np.frombuffer(r.stdout, "<i2").astype("float32") / 32768


# ---- 网站上的视频 ------------------------------------------------------

class _Log:
    def debug(self, m): pass
    def info(self, m): pass
    def warning(self, m): log.info("yt-dlp %s", m[:300])
    def error(self, m): log.info("yt-dlp %s", m[:300])


def _ydl(**kw):
    import yt_dlp
    import deno
    opt = {"quiet": True, "no_warnings": True, "noprogress": True, "logger": _Log(), "noplaylist": True, "socket_timeout": 25, "retries": 3, "fragment_retries": 5, "cachedir": False,
           "ffmpeg_location": ffmpeg(), "js_runtimes": {"deno": {"path": deno.find_deno_bin()}}, "color": "never", **kw}
    return yt_dlp.YoutubeDL(opt)


def why(e):
    s = str(e).lower()
    if any(k in s for k in ("log in", "login", "cookies", "sign in", "members", "private")):
        return "要登录才能看，把视频文件拖进来就行"
    if any(k in s for k in ("not available", "unavailable", "removed", "404", "geo")):
        return "这个视频打不开，可能已经下架或限制了地区"
    if "unsupported url" in s:
        return "这个网站的视频取不下来，把视频文件拖进来就行"
    return "没能取到视频，把视频文件拖进来就行"


def offline(e):
    """是网络没通，不是这一页没有视频。"""
    return bool(re.search(r"timed? ?out|getaddrinfo|name resolution|unable to connect|connection|remote end closed|unreachable|proxy|ssl|http error (429|5\d\d)", str(e), re.I))


warm = False


def knows(url):
    """视频组件里有没有专门对付这个网站的办法。只在本机判断，不联网。"""
    global warm
    from yt_dlp.extractor import gen_extractor_classes
    got = any(c.suitable(url) for c in gen_extractor_classes() if c.IE_NAME != "generic")
    warm = True
    return got


def info(url):
    """标题、长度、封面，不下载。"""
    with _ydl(skip_download=True) as y:
        d = y.extract_info(url, download=False)
        rows = list(d.get("entries") or []) if d.get("_type") == "playlist" else []
        d = rows[0] if rows else d
        seen = any((x.get("vcodec") or "?") != "none" for x in d.get("formats") or [d])
        return {"solo": len(rows) < 2 and seen, "title": d.get("title"), "dur": d.get("duration"), "thumb": d.get("thumbnail"), "author": d.get("uploader") or d.get("channel"), "live": 1 if d.get("is_live") else None}


PLAIN = (".mp4", ".webm", ".mov", ".m4v")          # 这几种到哪都认


def fit(src, out, safe=False, stop=None):
    """换成到处都认的 mp4：能只换封装就只换封装，不行再重压一遍。safe 表示要让浏览器也放得了。"""
    kind = run("-i", src, timeout=60).stderr.decode("utf-8", "replace")
    v = m[1] if (m := re.search(r"Video: (\w+)", kind)) else ""
    keep = v == "h264" and "yuv420p" in kind and "yuv420p10" not in kind if safe else v in ("h264", "hevc", "av1", "vp9", "mpeg4")
    press = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "25", "-pix_fmt", "yuv420p", "-vf", "scale='trunc(min(1280,iw)/2)*2':-2"]
    tmp = out.with_name("~" + out.name)
    for how in ([["-c:v", "copy", *(["-tag:v", "hvc1"] if v == "hevc" else [])]] if keep else []) + [press]:
        r = run("-i", src, "-map", "0:v:0", "-map", "0:a:0?", *how, "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-y", tmp, timeout=3600, stop=stop)
        if r.returncode == 0 and tmp.exists() and tmp.stat().st_size > 1000:
            os.replace(tmp, out)
            return True
        if over or stop and stop.is_set():
            raise InterruptedError
    tmp.unlink(missing_ok=True)
    log.warning("换不了格式 %s：%s", src.name, r.stderr[-300:].decode("utf-8", "replace"))
    return False


def download(url, out, sound=True, say=None, stop=None):
    """取一份 480p 左右的，够看清画面就行。优先要各处都放得了的格式。"""
    last, t0, live = [0], time.monotonic(), []

    def skip(d, *, incomplete=False):
        if d.get("is_live") or d.get("live_status") == "is_upcoming":
            live.append(1)
            return "还在播"

    def hook(d):
        if stop and stop.is_set():
            raise InterruptedError
        if not (d.get("total_bytes") or d.get("total_bytes_estimate") or d.get("fragment_count")) and time.monotonic() - t0 > 900:
            live.append(1)                  # 十五分钟还不知道有多长，多半是没有头的
            raise InterruptedError
        if say and d.get("status") == "downloading":
            n, of = d.get("downloaded_bytes") or 0, d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            p = int(n * 100 / of) if of else 0
            if p >= last[0] + 4:
                last[0] = p
                say(min(p, 99))
    base = out.with_name("~film")
    with _ydl(format="bv*+ba/b/bv*" if sound else "bv*/b", format_sort=["res:480", "vcodec:h264", "acodec:aac", "ext:mp4:m4a"], outtmpl=str(base) + ".%(ext)s", merge_output_format="mp4/mkv",
              max_filesize=1900 << 20, progress_hooks=[hook], match_filter=skip, concurrent_fragment_downloads=4, overwrites=True) as y:
        try:
            d = y.extract_info(url, download=True) or {}
        except Exception:                   # 上面喊停，会被包成别的错误
            if not live:
                raise
    if live:
        raise Dead("这是还没播完的直播，等播完再发来", "film")
    d = next(iter(d.get("entries") or []), d) if d.get("_type") == "playlist" else d
    got = [p for r in d.get("requested_downloads") or [] if (p := out.with_name(os.path.basename(r.get("filepath") or "~"))).is_file()]
    got = got or sorted((p for p in out.parent.glob("~film.*") if not re.search(r"\.f\w+\.|\.(part|ytdl|temp)", p.name)), key=lambda p: -p.stat().st_size)
    if not got or not probe(got[0]).get("w"):
        raise Dead("这一页里没有取到画面，把视频文件拖进来就行", "film")
    src = got[0]
    if src.suffix.lower() in PLAIN:
        final = out.with_suffix(src.suffix.lower())
        os.replace(src, final)
    else:
        final = out.with_suffix(".mp4")
        if not fit(src, final, stop=stop):
            raise Dead("这个视频的格式认不出来，把视频文件拖进来就行", "film")
    for p in out.parent.glob("~film.*"):
        p.unlink(missing_ok=True)
    return final


def subtitles(url, folder):
    """网站自带的字幕，优先人工的、中文的。返回 [(秒, 文字)]。"""
    want = ["zh-Hans", "zh-CN", "zh", "zh-Hant", "zh-TW", "ai-zh", "en", "en-US", "ai-en", "ja", "ko"]
    with _ydl(skip_download=True) as y:
        d = y.extract_info(url, download=False)
        d = (d.get("entries") or [d])[0] if d.get("_type") == "playlist" else d
        for pool in (d.get("subtitles") or {}, d.get("automatic_captions") or {}):
            pool = {k: v for k, v in pool.items() if k not in ("live_chat", "danmaku")}
            orig = d.get("language")
            for lang in dict.fromkeys([k for k in want if k in pool] + [k for k in pool if orig and k.startswith(orig)] + list(pool)[:1]):
                for f in sorted(pool[lang], key=lambda f: {"json3": 0, "srt": 1, "vtt": 2}.get(f.get("ext"), 9)):
                    if f.get("data"):
                        rows = cues(f["data"], f["ext"])
                    elif f.get("url") and f.get("ext") in ("json3", "srt", "vtt"):
                        rows = cues(y.urlopen(f["url"]).read().decode("utf-8", "replace"), f["ext"])
                    else:
                        continue
                    if rows:
                        return rows
    return []


def cues(s, ext):
    if ext == "json3":
        return [(e.get("tStartMs", 0) / 1000, t) for e in json.loads(s).get("events", []) if (t := "".join(g.get("utf8", "") for g in e.get("segs") or []).strip())]
    out = []
    for m in re.finditer(r"(?:(\d+):)?(\d+):(\d+)[.,]\d+\s*-->[^\n]*\n(.*?)(?=\n\s*\n|\Z)", s.replace("\r", ""), re.S):
        t = re.sub(r"<[^>]+>", "", m[4]).strip().replace("\n", " ")
        if t and (not out or out[-1][1] != t):
            out.append((int(m[1] or 0) * 3600 + int(m[2]) * 60 + int(m[3]), t))
    return out


def script(rows, every=20):
    """把零碎的字幕并成一行一小段，行首带时间。"""
    out, t0, buf = [], None, []
    for t, s in rows:
        if t0 is None or t - t0 >= every:
            if buf:
                out.append(f"[{util.clock(t0)}] {' '.join(buf)}")
            t0, buf = t, []
        buf.append(s)
    if buf:
        out.append(f"[{util.clock(t0)}] {' '.join(buf)}")
    return "\n".join(out)
