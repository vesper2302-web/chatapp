"""认出文件是什么，把里面的文字取出来。这里都是普通函数，放在线程里跑。"""
import contextlib
import csv
import html
import io
import json
import os
import re
import threading
import zipfile
from xml.etree import ElementTree as ET

from ..util import size_text

IMAGE = {"png", "jpg", "jpeg", "jfif", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "ico"}
VIDEO = {"mp4", "mov", "webm", "mkv", "avi", "m4v", "wmv", "flv", "3gp", "mpg", "mpeg", "mts", "m2ts"}
AUDIO = {"mp3", "m4a", "wav", "ogg", "oga", "flac", "aac", "opus", "amr", "wma"}
WORD, PPT = {"docx", "doc", "rtf", "odt", "docm"}, {"pptx", "ppt", "odp", "ppsx", "pps", "pptm"}
SHEET = {"xlsx", "xls", "xlsm", "csv", "tsv", "ods"}
CODE = set("""js mjs cjs ts tsx jsx py pyw rs go java kt kts swift c h cc cpp cxx hpp cs rb php pl lua r jl m mm scala dart ex exs erl hs clj fs vb sh bash zsh fish ps1 psm1 bat cmd
sql css scss sass less html htm xml svg vue svelte astro toml yaml yml ini cfg conf env properties gradle cmake makefile dockerfile tf proto graphql asm s v sv vhd tex bib diff patch ipynb""".split())
PLAIN = {"txt", "text", "log", "md", "markdown", "mdx", "rst", "json", "jsonl", "ndjson", "srt", "vtt", "ass", "lrc", "org", "adoc", "eml"}
PDFIUM = threading.Lock()       # PDFium 不能多线程同时用
LOOSE = threading.Lock()
MAX_TEXT = 2_000_000


@contextlib.contextmanager
def fresh(out):
    """先写到旁边，写完整了再换过去。中途停下或断电，不会留下半份让人当成好的。"""
    tmp = out.with_name(f"~{threading.get_ident()}-{out.name}")
    try:
        yield tmp
        try:
            os.replace(tmp, out)
        except PermissionError:                             # 别处同时做好了一份，正被人读着
            if not out.exists():
                raise
    finally:
        tmp.unlink(missing_ok=True)


def top(path, n):
    with open(path, "rb") as f:
        return f.read(n)


def book(path):
    """打开 Office、电子书这类压缩格式的文档。里面的文字解开后大得离谱，就不碰。"""
    z = zipfile.ZipFile(path)
    if any(i.file_size > 300 << 20 for i in z.infolist() if re.search(r"\.(xml|rels|x?html?|opf)$", i.filename, re.I) and not i.filename.startswith("xl/worksheets/")):
        z.close()
        raise ValueError("里面的内容大得不正常")
    return z


def ext_of(name):
    m = re.search(r"\.([A-Za-z0-9]{1,10})$", name or "")
    return m[1].lower() if m else ""


def kind_of(name, head=b""):
    """先看内容的开头，再看扩展名。"""
    x = ext_of(name)
    if head.startswith(b"%PDF"):
        return "pdf"
    if head[:8] == b"\x89PNG\r\n\x1a\n" or head[:3] == b"\xff\xd8\xff" or head[:6] in (b"GIF87a", b"GIF89a") or (head[:4] == b"RIFF" and head[8:12] == b"WEBP"):
        return "image"
    if head[4:8] == b"ftyp" and head[8:12] in (b"heic", b"heix", b"hevc", b"mif1", b"msf1", b"avif"):
        return "image"
    for kind, exts in (("image", IMAGE), ("video", VIDEO), ("audio", AUDIO), ("word", WORD), ("ppt", PPT), ("sheet", SHEET), ("code", CODE), ("text", PLAIN)):
        if x in exts:
            return kind
    if x == "pdf":
        return "pdf"
    if x == "epub":
        return "text"
    if head[4:8] == b"ftyp" or head[:4] == b"\x1aE\xdf\xa3":
        return "video"
    if head[:4] == b"PK\x03\x04":
        return "zip"
    if head and is_text(head):
        return "text"
    return "other"


def is_text(b):
    if b.startswith((b"\xff\xfe", b"\xfe\xff")):
        return True
    if b"\0" in b:
        return False
    odd = sum(c < 9 or 13 < c < 32 for c in b)
    return odd <= len(b) // 100


def decode(b):
    if b.startswith((b"\xff\xfe", b"\xfe\xff")):
        return b.decode("utf-16", "replace")
    for cut in range(4):
        try:
            return b[: len(b) - cut].decode("utf-8-sig")
        except UnicodeDecodeError as e:
            if e.start < len(b) - 4:
                break
    return b.decode("gb18030", "replace")


# ---- 认出来 ------------------------------------------------------------

def look(path, name):
    """返回写进文件行的描述：kind、label 和页数之类。读不懂也不报错。"""
    size, head = path.stat().st_size, top(path, 4096)
    kind, x, d = kind_of(name, head), ext_of(name), {}
    try:
        d = globals()["_look_" + kind](path, x)
    except KeyError:
        pass
    except Exception as e:
        d = {"bad": type(e).__name__}
    word = {"image": "图片", "pdf": "PDF", "word": "Word", "ppt": "PPT", "sheet": "表格", "code": "代码", "text": "Markdown" if x in ("md", "markdown", "mdx") else "电子书" if x == "epub" else "文本",
            "video": "视频", "audio": "录音", "zip": "压缩包", "other": x.upper() + " 文件" if x else "文件"}[kind]
    facts = d.pop("facts", "")
    return {"kind": kind, "ext": x, "size": size, "label": " · ".join(t for t in (word, facts, size_text(size)) if t), **d}


def _look_image(path, x):
    from PIL import Image, ImageOps
    heif()
    Image.MAX_IMAGE_PIXELS = 240_000_000
    with Image.open(path) as im:
        w, h = im.size
        if im.getexif().get(0x0112) in (5, 6, 7, 8):
            w, h = h, w
        return {"w": w, "h": h, "facts": f"{w}×{h}", "fmt": im.format, "moving": 1 if getattr(im, "is_animated", False) else None}


def _look_pdf(path, x):
    import pypdfium2 as pdfium
    with PDFIUM:
        try:
            pdf = pdfium.PdfDocument(path)
        except pdfium.PdfiumError as e:
            return {"facts": "有密码", "lock": 1} if "password" in str(e).lower() else {"bad": "pdf"}
        try:
            n = len(pdf)
        finally:
            pdf.close()
    return {"pages": n, "facts": f"{n} 页"}


def _look_word(path, x):
    if x not in ("docx", "docm"):
        return {}
    with book(path) as z:
        pics = sum(n.startswith("word/media/") for n in z.namelist())
        t = "".join(e.text or "" for e in ET.fromstring(z.read("word/document.xml")).iter() if e.tag.endswith("}t"))
    n = len(re.findall(r"[\u3400-\u9fff]|[A-Za-z0-9]+", t))
    return {"words": n, "pics": pics or None, "facts": f"约 {n:,} 字"}


def _look_ppt(path, x):
    if x not in ("pptx", "ppsx", "pptm"):
        return {}
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
    n = sum(bool(re.fullmatch(r"ppt/slides/slide\d+\.xml", k)) for k in names)
    pics = sum(k.startswith(("ppt/media/", "ppt/charts/chart", "ppt/diagrams/data")) for k in names)
    return {"pages": n, "pics": pics or None, "facts": f"{n} 页"}


def _look_sheet(path, x):
    if x in ("csv", "tsv"):
        n = decode(top(path, 20_000_000)).rstrip().count("\n") + 1
        return {"lines": n, "facts": f"{n:,} 行"}
    if x not in ("xlsx", "xlsm"):
        return {}
    with book(path) as z:
        wb = z.read("xl/workbook.xml").decode("utf-8", "replace")
    names = [html.unescape(n) for n in re.findall(r"<(?:\w+:)?sheet\b[^>]*?\bname=\"([^\"]*)\"", wb)]
    return {"sheets": len(names), "facts": f"{len(names)} 张工作表" if len(names) > 1 else (f"工作表 {names[0]}" if names else "")}


def _look_text(path, x):
    if x == "epub":
        return {}
    n = decode(top(path, 20_000_000)).count("\n") + 1
    return {"lines": n, "facts": f"{n:,} 行"}


_look_code = _look_text


def _look_zip(path, x):
    with zipfile.ZipFile(path) as z:
        n = sum(not i.is_dir() for i in z.infolist())
    return {"facts": f"{n} 个文件"}


def heif():
    try:
        import pillow_heif
        pillow_heif.register_heif_opener()
    except Exception:
        pass


# ---- 图片的几种尺寸 ----------------------------------------------------

def shrink(path, out, side, quality=86, force=None, loose=False):
    """缩到长边不超过 side，方向摆正。loose：缺了尾巴的图也打开，缺的那块留白。"""
    from PIL import Image, ImageFile, ImageOps
    if loose:
        with LOOSE:
            ImageFile.LOAD_TRUNCATED_IMAGES = True
            try:
                return shrink(path, out, side, quality, force)
            finally:
                ImageFile.LOAD_TRUNCATED_IMAGES = False
    heif()
    Image.MAX_IMAGE_PIXELS = 240_000_000
    with fresh(out) as tmp, Image.open(path) as im:
        im.draft("RGB", (side * 2, side * 2))
        im = ImageOps.exif_transpose(im)
        im.thumbnail((side, side), Image.LANCZOS)
        alpha = im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info
        if force == "JPEG" or not alpha:
            if alpha:
                back = Image.new("RGB", im.size, (255, 255, 255))
                rgba = im.convert("RGBA")
                back.paste(rgba, mask=rgba.getchannel("A"))
                im = back
            im = im.convert("RGB")
        else:
            im = im.convert("RGBA")
        kw = {"quality": quality}
        if out.suffix == ".webp":
            kw["method"] = 4
        im.save(tmp, **kw)
    return out


# ---- 取文字 ------------------------------------------------------------

def text_of(path, kind, x):
    if kind == "pdf":
        return pdf_text(path)
    if kind == "word" and x in ("docx", "docm"):
        return docx_text(path)
    if kind == "word" and x == "rtf":
        return rtf_text(decode(top(path, 50_000_000)))
    if kind == "ppt" and x in ("pptx", "ppsx", "pptm"):
        return pptx_text(path)
    if kind in ("word", "ppt", "sheet") and x in ("odt", "odp", "ods"):
        return odf_text(path)
    if kind == "sheet":
        if x in ("xlsx", "xlsm"):
            return xlsx_text(path)
        return decode(top(path, MAX_TEXT * 2)) if x in ("csv", "tsv") else ""
    if x == "epub":
        return epub_text(path)
    if x == "ipynb":
        return ipynb_text(path)
    if kind == "zip":
        return zip_text(path)
    if kind in ("text", "code"):
        return decode(top(path, MAX_TEXT * 2))
    return ""


def pdf_text(path):
    import pypdfium2 as pdfium
    out, n = [], 0
    with PDFIUM:
        pdf = pdfium.PdfDocument(path)
        try:
            for i in range(len(pdf)):
                page = pdf[i]
                tp = page.get_textpage()
                t = tp.get_text_bounded().replace("\r\n", "\n").strip()
                tp.close()
                page.close()
                if t:
                    out.append(f"[第 {i + 1} 页]\n{t}")
                    n += len(t)
                if n > MAX_TEXT:
                    break
        finally:
            pdf.close()
    return "\n\n".join(out)


def pdf_pages(path, outdir, n):
    """把前 n 页画成图，给没有文字的扫描件用。"""
    import pypdfium2 as pdfium
    made = []
    with PDFIUM:
        pdf = pdfium.PdfDocument(path)
        try:
            for i in range(min(n, len(pdf))):
                out = outdir / f"page-{i + 1}.jpg"
                if not out.exists():
                    page = pdf[i]
                    w, h = page.get_size()
                    with fresh(out) as tmp:
                        page.render(scale=min(3.0, 1500 / max(w, h, 1))).to_pil().convert("RGB").save(tmp, quality=82)
                    page.close()
                made.append(out)
        finally:
            pdf.close()
    return made


def pdf_shape(path):
    import pypdfium2 as pdfium
    with PDFIUM:
        pdf = pdfium.PdfDocument(path)
        try:
            return [round(h / max(w, 1), 4) for w, h in (pdf.get_page_size(i) for i in range(len(pdf)))]
        finally:
            pdf.close()


def pdf_leaf(path, i, out):
    """给人看的一页，比给 AI 的清楚些。"""
    import pypdfium2 as pdfium
    with PDFIUM:
        pdf = pdfium.PdfDocument(path)
        try:
            if 0 <= i < len(pdf):
                page = pdf[i]
                w, h = page.get_size()
                with fresh(out) as tmp:
                    page.render(scale=min(4.0, 1680 / max(w, 1), 4000 / max(h, 1))).to_pil().convert("RGB").save(tmp, quality=86)
                page.close()
        finally:
            pdf.close()


def tag(e):
    return e.tag.rsplit("}", 1)[-1]


def attr(e, name):
    return next((v for k, v in e.attrib.items() if k.rsplit("}", 1)[-1] == name), None)


def md_table(rows):
    rows = [[re.sub(r"\s+", " ", c).replace("|", "\\|").strip() for c in r] for r in rows if any(c.strip() for c in r)]
    if not rows:
        return ""
    w = max(map(len, rows))
    rows = [r + [""] * (w - len(r)) for r in rows]
    return "\n".join(["| " + " | ".join(rows[0]) + " |", "|" + " --- |" * w, *("| " + " | ".join(r) + " |" for r in rows[1:])])


def docx_text(path):
    with book(path) as z:
        doc = ET.fromstring(z.read("word/document.xml"))
        level = {}
        if "word/styles.xml" in z.namelist():
            for st in ET.fromstring(z.read("word/styles.xml")):
                if tag(st) == "style":
                    lv = next((attr(e, "val") for e in st.iter() if tag(e) == "outlineLvl"), None)
                    if lv and lv.isdigit() and int(lv) < 6:
                        level[attr(st, "styleId")] = int(lv) + 1

    def runs(p):
        out = []
        for e in p.iter():
            k = tag(e)
            if k == "t":
                out.append(e.text or "")
            elif k in ("tab",):
                out.append("\t")
            elif k in ("br", "cr"):
                out.append("\n")
            elif k == "drawing" or k == "pict":
                out.append("[图]")
        return "".join(out)

    def walk(node):
        for e in node:
            k = tag(e)
            if k == "p":
                t = runs(e).strip()
                if not t:
                    continue
                st = next((attr(s, "val") for s in e.iter() if tag(s) == "pStyle"), None)
                num = any(tag(s) == "numPr" for s in e.iter())
                yield ("#" * level[st] + " " if st in level else "- " if num else "") + t
            elif k == "tbl":
                yield md_table([[" ".join(runs(p) for p in c.iter() if tag(p) == "p") for c in r if tag(c) == "tc"] for r in e if tag(r) == "tr"])
            elif k in ("sdt", "sdtContent", "body"):
                yield from walk(e)
    return "\n\n".join(t for t in walk(doc) if t)[:MAX_TEXT]


def pptx_text(path):
    with book(path) as z:
        names = set(z.namelist())
        order = sorted((n for n in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)), key=lambda n: int(re.search(r"\d+", n)[0]))
        try:
            rels = {attr(r, "Id"): "ppt/" + attr(r, "Target").lstrip("/").removeprefix("ppt/") for r in ET.fromstring(z.read("ppt/_rels/presentation.xml.rels"))}
            ids = [e.attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id") for e in ET.fromstring(z.read("ppt/presentation.xml")).iter() if tag(e) == "sldId"]
            order = [rels[i] for i in ids if rels.get(i) in names] or order
        except Exception:
            pass
        out = []
        for i, n in enumerate(order):
            root, lines = ET.fromstring(z.read(n)), []
            for sp in root.iter():
                k = tag(sp)
                if k == "txBody":
                    for p in sp:
                        if tag(p) == "p" and (t := "".join(e.text or "" for e in p.iter() if tag(e) == "t").strip()):
                            lines.append(t)
                elif k == "tbl":
                    lines.append(md_table([["".join(e.text or "" for e in c.iter() if tag(e) == "t") for c in r if tag(c) == "tc"] for r in sp if tag(r) == "tr"]))
                elif k == "pic":
                    lines.append("[图]")
            rel = n.replace("slides/", "slides/_rels/") + ".rels"
            if rel in names:
                for r in ET.fromstring(z.read(rel)):
                    if (attr(r, "Type") or "").endswith("/notesSlide"):
                        note = "ppt/" + attr(r, "Target").replace("../", "")
                        if note in names:
                            t = " ".join("".join(e.text or "" for e in p.iter() if tag(e) == "t").strip() for p in ET.fromstring(z.read(note)).iter() if tag(p) == "p").strip()
                            t = re.sub(r"\s*\d+$", "", t)
                            if t:
                                lines.append(f"（备注：{t}）")
            out.append(f"[第 {i + 1} 页]\n" + "\n".join(x for x in lines if x))
    return "\n\n".join(out)[:MAX_TEXT]


def xlsx_text(path, rows=4000, cols=80):
    import openpyxl
    book(path).close()
    wb, out = openpyxl.load_workbook(path, read_only=True, data_only=True), []
    try:
        for ws in wb.worksheets:
            buf, n, blank = io.StringIO(), 0, 0
            w = csv.writer(buf, lineterminator="\n")
            for r in ws.iter_rows(values_only=True, max_col=min(ws.max_column or cols, cols)):
                r = ["" if v is None else f"{v:%Y-%m-%d}" if hasattr(v, "hour") and not (v.hour or v.minute or v.second) and hasattr(v, "year") else f"{v:g}" if isinstance(v, float) and abs(v) < 1e15 else str(v) for v in r]
                while r and not r[-1]:
                    r.pop()
                if not r:
                    blank += 1
                    if blank > 200:
                        break
                    continue
                blank = 0
                w.writerow(r)
                n += 1
                if n >= rows:
                    buf.write(f"（后面还有，共约 {ws.max_row} 行）\n")
                    break
            out.append(f"[工作表 {ws.title}]\n{buf.getvalue()}")
    finally:
        wb.close()
    return "\n".join(out)[:MAX_TEXT]


def strip_tags(s):
    s = re.sub(r"(?is)<(script|style|head)\b.*?</\1>", "", s)
    s = re.sub(r"(?i)<(br|/p|/div|/h\d|/li|/tr)[^>]*>", "\n", s)
    return re.sub(r"\n\s*\n+", "\n\n", html.unescape(re.sub(r"<[^>]+>", "", s))).strip()


def odf_text(path):
    with book(path) as z:
        out = []
        for e in ET.fromstring(z.read("content.xml")).iter():
            if tag(e) in ("p", "h"):
                out.append("".join(e.itertext()))
        return "\n".join(out)[:MAX_TEXT]


def epub_text(path):
    with book(path) as z:
        names = [n for n in z.namelist() if n.lower().endswith((".xhtml", ".html", ".htm"))]
        try:
            opf = next(n for n in z.namelist() if n.endswith(".opf"))
            root, base = ET.fromstring(z.read(opf)), opf.rsplit("/", 1)[0] + "/" if "/" in opf else ""
            items = {attr(e, "id"): base + attr(e, "href") for e in root.iter() if tag(e) == "item"}
            names = [items[attr(e, "idref")] for e in root.iter() if tag(e) == "itemref" and items.get(attr(e, "idref")) in names] or names
        except Exception:
            pass
        out, n = [], 0
        for k in names:
            t = strip_tags(decode(z.read(k)))
            out.append(t)
            n += len(t)
            if n > MAX_TEXT:
                break
    return "\n\n".join(out)


def ipynb_text(path):
    nb, out = json.loads(decode(top(path, 200_000_000))), []
    for c in nb.get("cells", []):
        src = "".join(c.get("source", []))
        out.append(src if c.get("cell_type") == "markdown" else f"```python\n{src}\n```")
        for o in c.get("outputs", []):
            t = "".join(o.get("text", []) or (o.get("data") or {}).get("text/plain", []))
            if t:
                out.append("输出：\n" + t[:3000])
    return "\n\n".join(out)[:MAX_TEXT]


def rtf_text(s):
    s = re.sub(r"\{\\\*[^{}]*\}|\{\\(fonttbl|colortbl|stylesheet|info|pict)[^{}]*(\{[^{}]*\}[^{}]*)*\}", "", s)
    s = re.sub(r"\\u(-?\d+)\??", lambda m: chr(int(m[1]) % 65536), s)
    s = re.sub(r"(?:\\'[0-9a-fA-F]{2})+", lambda m: bytes.fromhex(m[0].replace("\\'", "")).decode("gb18030", "replace"), s)
    s = re.sub(r"\\(par|line)\b ?", "\n", s)
    return re.sub(r"\\[a-zA-Z]+-?\d* ?|[{}]", "", s).strip()


def zip_text(path):
    """列出里面有什么，小的文本文件连内容一起。"""
    with zipfile.ZipFile(path) as z:
        items = [i for i in z.infolist() if not i.is_dir() and not re.search(r"(^|/)(__MACOSX|\.git|node_modules)/", i.filename)]
        out, n = ["压缩包里的文件：\n" + "\n".join(f"{i.filename}（{size_text(i.file_size)}）" for i in items[:400])], 0
        for i in items:
            if kind_of(i.filename) in ("text", "code") and i.file_size < 200_000 and n < 400_000 and not i.flag_bits & 1:
                t = decode(z.read(i))
                out.append(f"--- {i.filename}\n{t}")
                n += len(t)
    return "\n\n".join(out)
