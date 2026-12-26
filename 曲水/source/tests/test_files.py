"""图片、文件、视频：每位 AI 收到的是不是它真能读的东西。"""
import asyncio
import hashlib
import json
import os
import pathlib
import subprocess
import sys
import time

from kit import Check, Dev, Rig

ok = Check()
TMP = pathlib.Path(os.environ.get("QUSHUI_TMP") or ".") / "files"


def make():
    """现做一批样品，带中文、图片、表格、旋转标记。"""
    import imageio_ffmpeg
    import openpyxl
    import zipfile
    from PIL import Image, ImageDraw
    TMP.mkdir(parents=True, exist_ok=True)
    im = Image.new("RGB", (1200, 800), "#eef3f1")
    ImageDraw.Draw(im).rectangle((120, 200, 520, 600), fill="#2f6f8f")
    im.save(TMP / "图.png")
    ex = Image.Exif()
    ex[0x0112] = 6
    im.resize((4200, 2800)).save(TMP / "竖拍.jpg", exif=ex, quality=92)
    try:
        import pillow_heif
        pillow_heif.register_heif_opener()
        im.save(TMP / "照片.heic")
    except Exception as e:
        print("  （没有做出 heic 样品：", e, "）")
    pages = [Image.new("RGB", (800, 1100), "white") for _ in range(2)]
    ImageDraw.Draw(pages[0]).text((100, 100), "SCANNED 42", fill="black")
    pages[0].save(TMP / "扫描.pdf", save_all=True, append_images=pages[1:])
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "预算"
    for r in (["项目", "金额"], ["门票", 58], ["火车", 126.5]):
        ws.append(r)
    ws["B4"] = "=SUM(B2:B3)"
    wb.create_sheet("行程").append(["第一天", "人民公园"])
    wb.save(TMP / "预算.xlsx")
    (TMP / "清单.csv").write_bytes("名称,数量\n雨伞,2\n药品,1\n".encode("gb18030"))
    (TMP / "笔记.md").write_text("# 小标题\n\n- 一\n- 二\n", "utf-8")
    (TMP / "main.py").write_text("def f():\n    return '你好'\n", "utf-8")
    w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    with zipfile.ZipFile(TMP / "方案.docx", "w") as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr("word/document.xml", f'<?xml version="1.0"?><w:document xmlns:w="{w}"><w:body><w:p><w:r><w:t>第一节 目标</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>乙</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>结论是分三步走。</w:t></w:r></w:p></w:body></w:document>')
        z.write(TMP / "图.png", "word/media/image1.png")
    ff = imageio_ffmpeg.get_ffmpeg_exe()
    subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=6", "-f", "lavfi", "-i", "sine=440:d=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-y", str(TMP / "短片.mp4")], check=True)
    for name, how in (("旧片.avi", ["-c:v", "mpeg4", "-c:a", "libmp3lame"]), ("录屏.mkv", ["-c:v", "libx264", "-pix_fmt", "yuv420p10le", "-c:a", "libopus"])):
        subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=4", "-f", "lavfi", "-i", "sine=440:d=4", *how, "-y", str(TMP / name)], check=True)


async def main():
    if not (TMP / "录屏.mkv").exists():
        make()
    # 语音模型不参与这里，指到空目录
    rig = await Rig(QUSHUI_UNDO="1", QUSHUI_MODELS=str(TMP / "none")).start()
    try:
        await run(rig)
    except Exception:
        print((rig.data / "logs" / "hub.log").read_text("utf-8")[-3500:])
        raise
    finally:
        await rig.stop()


def last(log, who):
    return next((x for x in reversed(log) if x["who"] == who and "seen" in x), None)


def tail(seen):
    """只看最近一轮：最后一句自己说过的话之后。"""
    i = max([i for i, s in enumerate(seen) if s[0] == "assistant"] + [-1])
    return seen[i + 1:]


async def run(rig):
    a = await Dev(rig).on()
    await rig.keys()
    g = a.conv()["id"]
    get = lambda f, w: rig.s.get(f"{rig.base}/f/{f}/{w}")

    # 分块、断点
    raw = (TMP / "竖拍.jpg").read_bytes()
    id, half = "fpart00001", len(raw) // 2
    async with rig.s.put(f"{rig.base}/api/up/{id}", params={"o": 0, "n": len(raw), "name": "竖拍.jpg"}, data=raw[:half]) as r:
        ok((await r.json())["at"] == half, "收下前半")
    async with rig.s.put(f"{rig.base}/api/up/{id}", params={"o": 0, "n": len(raw), "name": "竖拍.jpg"}, data=raw) as r:
        ok(r.status == 409 and (await r.json())["at"] == half, "告诉对方从哪接着传")
    async with rig.s.put(f"{rig.base}/api/up/{id}", params={"o": half, "n": len(raw), "name": "竖拍.jpg"}, data=raw[half:]) as r:
        f = (await r.json())["file"]
    ok(f["kind"] == "image" and (f["w"], f["h"]) == (2800, 4200) and f.get("thumb"), "拼好并按拍摄方向量尺寸", f)
    async with get(id, "thumb") as r:
        from PIL import Image
        import io
        im = Image.open(io.BytesIO(await r.read()))
        ok(im.height > im.width and r.headers["Content-Type"] == "image/webp", "缩略图方向是正的", im.size)

    # 各种文件认得对
    want = {"图.png": ("image", "1200×800"), "扫描.pdf": ("pdf", "2 页"), "预算.xlsx": ("sheet", "2 张工作表"), "清单.csv": ("sheet", "行"), "笔记.md": ("text", "Markdown"), "main.py": ("code", "代码"), "方案.docx": ("word", "Word"), "短片.mp4": ("video", "0:06")}
    if (TMP / "照片.heic").exists():
        want["照片.heic"] = ("image", "1200×800")
    F = {}
    for n, (kind, word) in want.items():
        F[n] = await rig.put(TMP / n)
        ok(F[n]["kind"] == kind and word in F[n]["label"], f"认出 {n}", F[n])
    ok(F["短片.mp4"].get("poster") and F["短片.mp4"]["dur"] == 6, "视频有封面和长度", F["短片.mp4"])
    if "照片.heic" in F:
        async with get(F["照片.heic"]["id"], "view") as r:
            ok((await r.read())[:2] == b"\xff\xd8", "苹果照片转成能看的")

    # 图片：三家都收到图
    await rig.ctl(reset=1)
    r = await a.say(g, "图里有什么", files=[F["图.png"]["id"], id])
    log = await rig.log()
    ok(all(m["state"] == "ok" for m in a.round(r)) and not any("bad" in x for x in log), "带图的一轮说完", (a.round(r), [x for x in log if "bad" in x]))
    for w in ("gpt", "gem", "ds"):
        pics = [s for s in last(log, w)["seen"] if s[0] == "image"]
        ok(len(pics) == 2 and pics[0][1] == "image/png" and pics[1][1] == "image/jpeg" and pics[1][2] < 4 << 20, f"{w} 真的收到两张图", pics)
    ok(sorted(a.db["files"][id]["read"]) == ["ds", "gem", "gpt"], "记下谁看过", a.db["files"][id])

    # 没传完整的图能看多少看多少；彻底坏掉的说一句，不拖累别的
    raw = (TMP / "竖拍.jpg").read_bytes()
    (TMP / "半张.jpg").write_bytes(raw[:len(raw) * 6 // 10])
    (TMP / "坏图.png").write_bytes(b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 16)
    half, bad = await rig.put(TMP / "半张.jpg"), await rig.put(TMP / "坏图.png")
    ok(half.get("thumb") and half.get("view") and bad["kind"] == "image" and not bad.get("thumb"), "没传完整的图也有预览", (half, bad))
    await rig.ctl(reset=1)
    r = await a.say(g, "这两张呢", files=[half["id"], bad["id"]])
    log = await rig.log()
    ok(all(m["state"] == "ok" for m in a.round(r)), "图坏了，几位照样回答", a.round(r))
    for w in ("gpt", "gem", "ds"):
        t = tail(last(log, w)["seen"])
        ok([s[1] for s in t if s[0] == "image"] == ["image/jpeg"] and "《坏图.png》：打不开" in str(t), f"{w} 收到半张图和一句说明", t)

    # 文件：各走各的路
    await rig.ctl(reset=1)
    r = await a.say(g, "读一下这些", files=[F[n]["id"] for n in ("扫描.pdf", "预算.xlsx", "清单.csv", "笔记.md", "main.py")])
    log = await rig.log()
    ok(all(m["state"] == "ok" for m in a.round(r)), "带文件的一轮说完", a.round(r))
    gpt, gem, ds = (last(log, w)["seen"] for w in ("gpt", "gem", "ds"))
    ok({s[2] for s in gpt if s[0] == "file"} == {"application/pdf", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv"}, "GPT 收到 PDF 和表格原件", [s[:3] for s in gpt if s[0] == "file"])
    ok(len([s for s in gem if s[0] == "document"]) == 3, "Gemini 收到原件", [s[:3] for s in gem])
    ok(any(s[0] == "file" for s in ds) and any("门票,58" in str(s) and "[工作表 行程]" in str(s) for s in ds) and any("雨伞,2" in str(s) for s in ds), "DeepSeek 用文档解析读 PDF，表格转成文字，GBK 也不乱码", ds)
    ok(all(any("# 小标题" in str(s) for s in x) and any("return '你好'" in str(s) for s in x) for x in (gpt, gem, ds)), "Markdown 和代码三家都读到")
    up = [x for x in log if x.get("file")]
    await a.say(g, "再说说", order=["ds"])
    ok(len(up) == 1 and len([x for x in await rig.log() if x.get("file")]) == 1, "同一个文件不重复上传")

    # 只收文字的模型：图片由别人描述
    await rig.do("ai.set", ai="ds", via="key", model="deepseek-v4-pro")
    await rig.ctl(reset=1)
    r = await a.say("dm-ds", "这张图呢", files=[(await rig.put(TMP / "图.png"))["id"]])
    m = a.round(r)[0]
    ds = last(await rig.log(), "ds")["seen"]
    ok(m["state"] == "ok" and m.get("note") == "图片由 Gemini 描述" and any("右边写着 42" in str(s) for s in ds), "看不了图的模型，由 Gemini 描述给它", (m, ds))
    r = await a.say("dm-ds", "这份呢", files=[(await rig.put(TMP / "预算.xlsx"))["id"], (await rig.put(TMP / "方案.docx"))["id"]])
    ds = last(await rig.log(), "ds")["seen"]
    ok(any("结论是分三步走" in str(s) and "| 甲 | 乙 |" in str(s) for s in ds), "Word 也能转成文字，表格还在", ds)
    await rig.do("ai.set", ai="ds", via="key", model="deepseek-flash")
    # 文档解析没成：退回本机文字和页面图
    await rig.ctl(reset=1)
    await rig.ctl(who="ds", nofile=1)
    r = await a.say("dm-ds", "这份呢", files=[(await rig.put(TMP / "扫描.pdf"))["id"]])
    ds = last(await rig.log(), "ds")["seen"]
    ok(a.round(r)[0]["state"] == "ok" and len([s for s in tail(ds) if s[0] == "image"]) == 2, "扫描件解析没成就给页面图", tail(ds))
    await rig.ctl(who="ds", nofile=0)

    # 不支持图片的兼容接口
    x = (await rig.do("ai.new", name="本地", base=rig.mock + "/compat/v1", key="sk-compat", model="qwen-local"))["ai"]
    r = await a.say("dm-" + x, "看看这张", files=[(await rig.put(TMP / "图.png"))["id"]])
    m = a.round(r)[0]
    ok(m["state"] == "ok" and m.get("note") == "图片由 Gemini 描述", "兼容接口不收图时自动换成描述", m)

    # 视频文件：Gemini 看原片，其他人读笔记看截图
    await rig.ctl(reset=1)
    await rig.ctl(who="gem", cutup=1, blip=2)
    r = await a.say(g, "讲讲这个视频", files=[F["短片.mp4"]["id"]], order=["gem", "gpt", "ds"])
    rows, log = a.round(r), await rig.log()
    ok([m["state"] for m in rows] == ["ok"] * 3, "带视频的一轮说完", rows)
    ok([m.get("note") for m in rows] == ["看了原片", "读了 Gemini 的笔记和关键画面", "读了 Gemini 的笔记和关键画面"], "名字旁写明依据", [m.get("note") for m in rows])
    up = [x for x in log if x["who"] == "upload"]
    raw = (TMP / "短片.mp4").read_bytes()
    ok(len(up) == 1 and up[0]["sha"] == hashlib.sha256(raw).hexdigest(), "视频只传一次，中途断线接着传，内容没坏", up)
    gpt = tail(last(log, "gpt")["seen"])
    ok(any("停在谁面前" in str(s) and "◆" not in str(s) for s in gpt) and len([s for s in gpt if s[0] == "image"]) == 3 and any("画面 0:03" in str(s) for s in gpt), "GPT 拿到笔记和三张关键画面", gpt)
    async with get(F["短片.mp4"]["id"], "notes") as r2:
        o = await r2.json()
    ok(o["how"] == "gem" and len(o["frames"]) == 3, "界面也能看到笔记", o)
    async with rig.s.get(f"{rig.base}/f/{F['短片.mp4']['id']}/raw", headers={"Range": "bytes=0-99"}) as r2:
        ok(r2.status == 206 and r2.headers["Content-Type"] == "video/mp4", "视频能拖动播放", r2.headers)

    # Gemini 没有接入时：没有对白就给截图
    await rig.do("ai.key", ai="gem", via="key", key="")
    r = await a.say("dm-gpt", "看看这段", files=[(await rig.put(TMP / "短片.mp4"))["id"]])
    m, gpt = a.round(r)[0], last(await rig.log(), "gpt")["seen"]
    ok(m["state"] == "ok" and len([s for s in gpt if s[0] == "image"]) >= 3, "没有 Gemini 也能靠截图参与", (m, gpt))
    await rig.do("ai.key", ai="gem", via="key", key="AIza-test")

    # Gemini 一时连不上：GPT 先靠截图回答；重新回答时再请 Gemini 看
    await rig.ctl(reset=1)
    await rig.ctl(who="gem", fail=[503] * 3)
    x = await rig.put(TMP / "短片.mp4")
    r = await a.say("dm-gpt", "看看这段", files=[x["id"]])
    m = a.round(r)[0]
    ok(m["state"] == "ok" and m.get("note") == "看了截图", "Gemini 一时连不上，GPT 不用跟着等", m)
    await asyncio.sleep(1.1)
    await rig.do("redo", msg=m["id"])
    await a.until(lambda d: d.db["msgs"][m["id"]]["state"] == "ok" and d.db["msgs"][m["id"]].get("note") != "看了截图", why="重新回答")
    ok(a.db["msgs"][m["id"]].get("note") == "读了 Gemini 的笔记和关键画面" and a.db["files"][x["id"]]["notes"] == "gem", "重新回答时，Gemini 已经看过了", a.db["msgs"][m["id"]])

    # 录音：听写组件还没装时照实说，不把空的记成结果
    wav = TMP / "录音.wav"
    import imageio_ffmpeg
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=440:d=2", "-y", str(wav)], check=True)
    x = await rig.put(wav)
    async with get(x["id"], "text") as r2:
        ok((await r2.json())["text"] == "" and not (rig.data / "media" / x["id"] / "text.txt").exists(), "没装听写组件时打开录音，不留下空结果")
    await a.say("dm-gpt", "录音里说了什么", files=[x["id"]])
    ok("还没有装听写组件" in str(tail(last(await rig.log(), "gpt")["seen"])), "也告诉 AI 是怎么回事", tail(last(await rig.log(), "gpt")["seen"]))

    # 少见的格式：给 Gemini 的换成 mp4，浏览器放不了的也换一份
    import imageio_ffmpeg
    ff = imageio_ffmpeg.get_ffmpeg_exe()
    for name in ("旧片.avi", "录屏.mkv"):
        x = await rig.put(TMP / name)
        async with get(x["id"], "film") as r2:
            (TMP / "back.mp4").write_bytes(await r2.read())
            got = subprocess.run([ff, "-hide_banner", "-i", str(TMP / "back.mp4")], capture_output=True, encoding="utf-8", errors="replace").stderr
            ok(x["kind"] == "video" and x.get("poster") and r2.status == 200 and "Video: h264" in got and "yuv420p(" in got and "Audio: aac" in got, f"{name} 换成到处能放的一份", (x, r2.status, got[-400:]))
    await rig.ctl(reset=1)
    r = await a.say("dm-gem", "这段呢", files=[x["id"]])
    up = [i for i in await rig.log() if i["who"] == "upload"]
    ok(a.round(r)[0].get("note") == "看了原片" and up and up[0].get("mime", "video/mp4") == "video/mp4", "mkv 也能交给 Gemini 看原片", (a.round(r), up))

    # 换格式换到一半停下，再要一次照样好
    x = await rig.put(TMP / "录屏.mkv")
    await a.say("dm-gem", "这段呢", files=[x["id"]], wait=False)
    await asyncio.sleep(.12)
    await rig.do("stop", conv="dm-gem")
    r = await a.say("dm-gem", "还是这段", files=[x["id"]])
    ok(a.round(r)[0].get("note") == "看了原片" and not list((rig.data / "media" / x["id"]).glob("~*")), "换格式时停下再来，不会两份打架", (a.round(r), list((rig.data / "media" / x["id"]).iterdir())))

    # 太长的视频：原片装不下就改读别的，不说“聊得太长了”
    await rig.ctl(reset=1)
    await rig.ctl(who="gem", longfilm=1)
    r = await a.say("dm-gem", "讲讲", files=[(await rig.put(TMP / "录屏.mkv"))["id"]])
    m, gem = a.round(r)[0], last(await rig.log(), "gem")["seen"]
    ok(m["state"] == "ok" and m.get("note") == "看了截图" and len([s for s in gem if s[0] == "image"]) >= 2, "特别长的视频改看截图和文字", (m, gem))
    await rig.ctl(reset=1)

    # YouTube 链接直接给 Gemini；它不收就取下来
    await rig.ctl(reset=1)
    r = await a.say("dm-gem", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", wait=False)
    await a.settle(r, 40)
    gem = last(await rig.log(), "gem")["seen"]
    me = a.db["msgs"][r]
    ok(["video", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"] in gem and me["text"] == "" and a.db["files"][me["files"][0]]["yt"] == "dQw4w9WgXcQ", "链接变成卡片，原链接直接交给 Gemini", (gem, me))

    # 看着像视频网站、其实没有视频的链接
    r = await a.say("dm-ds", "https://x.com/qushui_no_such/status/1", wait=False)
    ok((a.db["msgs"].get(r) or {}).get("files") or 1, "")
    await a.settle(r, 70)
    me = a.db["msgs"][r]
    ok(not me.get("files") and me["text"] == "https://x.com/qushui_no_such/status/1" and a.round(r)[0]["state"] == "ok", "不是视频的链接照旧是一行字", me)
    ok((await rig.do("link.look", url="https://example.com/a"))["film"] == 0 and (await rig.do("link.look", url="https://vimeo.com/1"))["film"] == 1, "贴进来就分得清")

    # 直播没有头：说清楚，不一直取下去
    await rig.ctl(reset=1)
    t = time.time()
    r = await a.say("dm-ds", rig.mock + "/live.m3u8", wait=False)
    await a.settle(r, 40)
    ds = last(await rig.log(), "ds")["seen"]
    ok("还没播完的直播" in str(ds) and time.time() - t < 30, f"还在播的直播不去取，说清楚原因（{time.time() - t:.1f} 秒）", ds)

    # 点开文档时按页看
    async with get(F["扫描.pdf"]["id"], "pages") as p1, get(F["扫描.pdf"]["id"], "page-1") as p2, get(F["扫描.pdf"]["id"], "page-9") as p3:
        ok(len((await p1.json())["pages"]) == 2 and p2.headers["Content-Type"].startswith("image/") and len(await p2.read()) > 1000 and p3.status == 404, "PDF 能一页一页看", (p1.status, p2.status, p3.status))

    # Office 转 PDF（这台电脑装了 Office）
    if a.sys["office"]:
        async with get(F["方案.docx"]["id"], "pages") as p1:
            ok(len((await p1.json())["pages"]) >= 1, "Word 也能按页看")
        await rig.ctl(reset=1)
        t = time.time()
        r = await a.say(g, "看看这份 Word", files=[F["方案.docx"]["id"]], order=["gpt"], wait=False)
        await a.settle(r, 90)
        gpt = tail(last(await rig.log(), "gpt")["seen"])
        ok(any(s[0] == "file" and s[2] == "application/pdf" and s[1] == "方案.pdf" for s in gpt), f"带图的 Word 先转成 PDF 再给 GPT（{time.time() - t:.1f} 秒）", gpt)
        y = await rig.put(TMP / "方案.docx")
        await a.say(g, "这份呢", files=[y["id"]], order=["gpt"], wait=False)
        await asyncio.sleep(.6)
        await rig.do("stop", conv=g)
        r = await a.say(g, "再看看", files=[y["id"]], order=["gpt"], wait=False)
        await a.settle(r, 90)
        gpt = tail(last(await rig.log(), "gpt")["seen"])
        ok(any(s[0] == "file" and s[2] == "application/pdf" for s in gpt), "Word 转到一半停下，再要一次照样好", (a.round(r), gpt))

    # 删掉后，本机和供应商那边的副本都清掉；撤回来的附件还在输入框里，得留着
    n = F["短片.mp4"]["id"]
    ids = [m["id"] for m in a.msgs(None) if n in (m.get("files") or [])]
    await rig.ctl(who="gem", nodel=1)
    await rig.do("del", msgs=ids)
    keep = (await rig.put(TMP / "main.py"))["id"]
    await rig.do("recall", msg=await a.say("dm-ds", "看看这个", files=[keep]))
    await a.say("dm-ds", rig.mock + "/hang.mp4", wait=False)
    await asyncio.sleep(2)
    t = time.time()
    async with rig.s.post(rig.base + "/api/host/quit") as q:
        ok(q.status == 200, "能从本机叫它退出")
    code = await asyncio.to_thread(rig.ph.wait, 40)
    ok(code == 0 and time.time() - t < 6, f"还在等一个不回话的网站，也马上就能退出（{time.time() - t:.1f} 秒）", code)
    rig.up_hub()
    await rig.ready()
    await asyncio.sleep(1)
    ok(not (rig.data / "media" / n).exists(), "过了反悔期，文件夹删掉")
    ok(not any(x["who"] == "gem" and x.get("del") for x in await rig.log()), "Gemini 那边暂时删不掉")
    await rig.ctl(who="gem", nodel=0)
    rig.ph.terminate()
    rig.ph.wait()
    rig.up_hub()
    await rig.ready()
    await asyncio.sleep(1)
    ok(any(x["who"] == "gem" and x.get("del") for x in await rig.log()), "记着，下次整理时把交给 Gemini 的副本也删掉")
    b = await Dev(rig, "d2").on()
    r = await b.say("dm-gpt", "再发一次", files=[keep])
    ok((rig.data / "media" / keep).exists() and b.round(r)[0]["state"] == "ok" and "main.py" in str(last(await rig.log(), "gpt")["seen"]), "撤回来的附件过了反悔期还能再发", b.round(r))
    await b.off()
    errs = [ln for ln in (rig.data / "logs" / "hub.log").read_text("utf-8").splitlines() if " E " in ln or "Traceback" in ln]
    ok(not errs, "主机日志没有报错", errs[:5])
    for ln in (rig.data / "logs" / "hub.log").read_text("utf-8").splitlines():
        if "office" in ln or "reader" in ln:
            print("   ", ln[:400])


def halt():
    """主机收工时，正在转的视频一起停。"""
    import threading
    sys.path.insert(0, str(pathlib.Path(__file__).parent.parent))
    from hub.reader import film
    t = threading.Thread(target=lambda: film.run("-re", "-f", "lavfi", "-i", "testsrc=d=60", "-f", "null", "-"))
    t.start()
    time.sleep(.6)
    p, t0 = next(iter(film.procs)), time.time()
    film.halt()
    t.join(5)
    ok(not t.is_alive() and p.poll() is not None and time.time() - t0 < 3, "收工时不留没人管的 ffmpeg")


asyncio.run(main())
halt()
ok.end()
