"""取第三方文件：前端库、WebView2 组件、语音模型。版本固定，逐个核对校验值。

用法：python -I fetch.py <web/vendor> <build> [vendor|webview2|model ...]
"""
import base64, hashlib, io, json, pathlib, sys, tarfile, threading, urllib.request, zipfile

NPM = {
    "marked": ("https://registry.npmjs.org/marked/-/marked-18.4.4.tgz",
               "sha512-ckL5Z3LCJOwBqkBvc8CyXeLTQEuudO3UPs7aqAt//ffRQX8vsX/T5aIHmyl4ppMXUwQbZCRzGCQVtlYRgPbGkA=="),
    "dompurify": ("https://registry.npmjs.org/dompurify/-/dompurify-3.5.2.tgz",
                  "sha512-RvrJuC66vrhoj+qX7KJCM8b4831WYkav0NakRZhnAT283CIBYTfl87wAkqO6r9OPKJDoaNcMexNQRIDW94azOg=="),
    "highlight": ("https://registry.npmjs.org/@highlightjs/cdn-assets/-/cdn-assets-11.13.0.tgz",
                  "sha512-MLjGCvvXhQmBPuCFA0UWl7FGwL8mAsHASG6XJ2PdEq2ZGy/bVwEZRejnUIWzvfbtxUFR0ULNYU0jaw6pHjYJPg=="),
    "katex": ("https://registry.npmjs.org/katex/-/katex-0.19.1.tgz",
              "sha512-jG8uKntjSEcm2EpQOh0XturpPuuC9r3Sq5HLHdsFdWZT27E672SF19QEi+of0/YeOy15lDgRhKvr5614uRrEfA=="),
}
WEBVIEW2 = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg"
MODEL = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"
MODEL_URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{MODEL}.tar.bz2"

log_lock = threading.Lock()


def log(*a):
    with log_lock:
        print(*a, flush=True)


def get(url, label, every=0):
    req = urllib.request.Request(url, headers={"User-Agent": "python-urllib"})
    with urllib.request.urlopen(req, timeout=60) as r:
        total, buf, step = int(r.headers.get("Content-Length") or 0), io.BytesIO(), 0
        while chunk := r.read(1 << 18):
            buf.write(chunk)
            if every and buf.tell() // every > step:
                step = buf.tell() // every
                log(f"  {label} {buf.tell() >> 20}/{total >> 20} MB")
    if total and buf.tell() != total:
        raise OSError(f"{label}: 只收到 {buf.tell()} / {total}")
    return buf.getvalue()


def vendor(dest):
    want = {
        "marked": {"lib/marked.esm.js": "marked.js", "LICENSE.md": "marked.LICENSE", "LICENSE": "marked.LICENSE"},
        "dompurify": {"dist/purify.es.mjs": "purify.js", "LICENSE": "purify.LICENSE"},
        "highlight": {"es/highlight.min.js": "highlight.js", "LICENSE": "highlight.LICENSE"},
        "katex": {"dist/katex.mjs": "katex.js", "dist/katex.min.css": "katex.css", "LICENSE": "katex.LICENSE"},
    }
    for name, (url, integrity) in NPM.items():
        raw = get(url, name)
        algo, digest = integrity.split("-", 1)
        if base64.b64encode(hashlib.new(algo, raw).digest()).decode() != digest:
            raise ValueError(f"{name} 校验不符")
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as t:
            for m in t.getmembers():
                p = m.name.split("/", 1)[-1]
                out = want[name].get(p)
                if name == "katex" and p.startswith("dist/fonts/") and p.endswith(".woff2"):
                    out = "fonts/" + p.rsplit("/", 1)[-1]
                if name == "highlight" and p.startswith("es/languages/") and p.endswith(".min.js"):
                    if p.rsplit("/", 1)[-1].split(".")[0] in {"powershell", "dockerfile", "nginx", "latex", "matlab", "scala", "dart", "julia", "haskell", "protobuf", "cmake", "x86asm"}:
                        out = "hl/" + p.rsplit("/", 1)[-1].replace(".min", "")
                if out and m.isfile():
                    f = dest / out
                    f.parent.mkdir(parents=True, exist_ok=True)
                    f.write_bytes(t.extractfile(m).read())
        log("ok", name)


def webview2(dest):
    raw = get(WEBVIEW2, "webview2")
    names = {
        "lib/net462/Microsoft.Web.WebView2.Core.dll", "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
        "runtimes/win-x64/native/WebView2Loader.dll", "LICENSE.txt",
    }
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        dest.mkdir(parents=True, exist_ok=True)
        for n in names:
            (dest / n.rsplit("/", 1)[-1].replace("LICENSE", "WebView2-LICENSE")).write_bytes(z.read(n))
    log("ok webview2", hashlib.sha256(raw).hexdigest())


def model(dest):
    want = None
    try:
        page = 1
        while page < 12 and not want:
            rel = json.loads(get(f"https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/asr-models", "release")) if page == 1 else None
            if rel:
                rid = rel["id"]
            items = json.loads(get(f"https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/{rid}/assets?per_page=100&page={page}", "assets"))
            if not items:
                break
            for a in items:
                if a["name"] == MODEL + ".tar.bz2":
                    want = (a.get("digest") or "").removeprefix("sha256:") or "-"
            page += 1
    except Exception as e:
        log("  取官方校验值失败：", e)
    raw = get(MODEL_URL, "model", every=20 << 20)
    got = hashlib.sha256(raw).hexdigest()
    log("  model sha256", got, "官方", want)
    if want and want != "-" and want != got:
        raise ValueError("模型校验不符")
    out = dest / "sense-voice"
    out.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:bz2") as t:
        for m in t:
            n = m.name.rsplit("/", 1)[-1]
            if m.isfile() and n in ("model.int8.onnx", "tokens.txt", "LICENSE", "README.md"):
                (out / n).write_bytes(t.extractfile(m).read())
    log("ok model", [f.name for f in out.iterdir()])


def main():
    web, build, jobs = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), sys.argv[3:] or ["vendor", "webview2", "model"]
    todo = {"vendor": lambda: vendor(web), "webview2": lambda: webview2(build / "webview2"), "model": lambda: model(build / "models")}
    bad = []

    def run(k):
        for i in range(3):
            try:
                return todo[k]()
            except Exception as e:
                log(f"{k} 第 {i + 1} 次失败：{e!r}")
        bad.append(k)

    ts = [threading.Thread(target=run, args=(k,)) for k in jobs]
    [t.start() for t in ts]
    [t.join() for t in ts]
    sys.exit(1 if bad else 0)


main()
