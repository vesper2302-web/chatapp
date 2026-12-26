"""把各部分拼成一份能直接用的目录、一个完整的压缩包，或者一个更新包。

    python tools/build.py dir <目标目录> --from <build>     完整一份：外壳、程序、运行环境、语音模型
    python tools/build.py pack <输出目录> --from <build>    同样的一份打成 曲水-x.y.z-完整版.zip，拿到哪台 Windows 上解压就能用
    python tools/build.py update <输出目录> --from <build>  更新包 曲水-x.y.z.zip，拖进聊天窗口就能换上

<build> 是 tools/fetch.py 取依赖的地方，里面有 webview2/ runtime/ models/；也可以直接写装好的那个文件夹（它的 bin/ 就是 webview2/）。
在装好的电脑上改了 source 里的代码、把 version.json 的版本号加一，就能这样打更新包：

    runtime\\python.exe source\\tools\\build.py update <输出目录> --from .
"""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
CSC = r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
SKIP = shutil.ignore_patterns("__pycache__", "*.pyc", "icons-src")
IDLE = {"include", "libs", "tcl", "share", *("Lib/" + x for x in ("test", "idlelib", "tkinter", "turtledemo", "ensurepip", "lib2to3"))}     # 运行环境里用不上的


def version():
    return json.loads((ROOT / "version.json").read_text("utf-8"))["version"]


def lean(root):
    """拷运行环境时跳过用不上的；Scripts 里只留 deno，取 YouTube 的视频要靠它。"""
    def skip(d, names):
        at = pathlib.Path(d).relative_to(root).as_posix()
        return SKIP(d, names) | {n for n in names if (n if at == "." else f"{at}/{n}") in IDLE or at == "Scripts" and n != "deno.exe"}
    return skip


def dlls(build):
    return next(d for d in (build / "webview2", build / "bin") if (d / "WebView2Loader.dll").exists())


def exe(build, out):
    """外壳用系统自带的编译器编，不用装别的。"""
    out.mkdir(parents=True, exist_ok=True)
    wv, ver = dlls(build), out / "~version.cs"
    ver.write_text("".join(f'[assembly: System.Reflection.Assembly{k}("{version()}.0")]\n' for k in ("Version", "FileVersion")), "utf-8")
    for n in ("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll"):
        shutil.copy2(wv / n, out / n)
    r = subprocess.run([CSC, "/nologo", "/utf8output", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001", "/warn:4", f"/out:{out / 'Qushui.exe'}", f"/win32icon:{ROOT / 'host/qushui.ico'}",
                        f"/win32manifest:{ROOT / 'host/app.manifest'}", f"/resource:{ROOT / 'host/qushui.ico'},qushui.ico", f"/reference:{wv / 'Microsoft.Web.WebView2.Core.dll'}", f"/reference:{wv / 'Microsoft.Web.WebView2.WinForms.dll'}",
                        str(ver), *map(str, sorted((ROOT / "host").glob("*.cs")))], capture_output=True)
    ver.unlink()
    print((r.stdout + r.stderr).decode("utf-8", "replace").strip())
    if r.returncode:
        raise SystemExit("外壳没有编译成功")


def program(build, app):
    """更新时整个换掉的那部分。"""
    for n in ("hub", "web"):
        shutil.copytree(ROOT / n, app / n, ignore=SKIP)
    shutil.copy2(ROOT / "version.json", app / "version.json")
    exe(build, app / "host")


def full(build, out):
    if (out / "app").exists() or (out / "data").exists():
        raise SystemExit(f"{out} 里已经有东西了，不覆盖")
    program(build, out / "app")
    (out / "bin").mkdir(parents=True)
    for f in (out / "app/host").glob("*.dll"):
        shutil.copy2(f, out / "bin" / f.name)
    shutil.copy2(out / "app/host/Qushui.exe", out / "Qushui.exe")
    shutil.copy2(dlls(build) / "WebView2-LICENSE.txt", out / "bin/WebView2-LICENSE.txt")
    shutil.copytree(ROOT, out / "source", ignore=SKIP)
    if (ROOT / "README.md").exists():
        shutil.copy2(ROOT / "README.md", out / "说明.md")
    shutil.copytree(build / "runtime", out / "runtime", ignore=lean(build / "runtime"))
    shutil.copytree(build / "models", out / "models", ignore=SKIP)
    # 先编译好，第一次打开就快。按内容而不是按时间核对：压缩包只记到两秒，解压后时间对不上会白编一遍。-s 去掉这台电脑上的路径
    for d, how in (("runtime/Lib", "unchecked-hash"), ("app/hub", "checked-hash")):
        subprocess.run([out / "runtime/python.exe", "-m", "compileall", "-q", "-j", "0", "--invalidation-mode", how, "-s", out, out / d], stdout=subprocess.DEVNULL)


def squeeze(src, z, top):
    """src 里的全部文件打成一个 zip，都放在 top 下面。"""
    part = z.with_name(z.name + ".part")
    with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as f:
        for p in sorted(src.rglob("*")):
            if p.is_file():
                f.write(p, top + p.relative_to(src).as_posix())
    os.replace(part, z)
    print(z, os.path.getsize(z))


def pack(build, out):
    tmp = out / "tmp-pack"
    if tmp.exists():
        raise SystemExit(f"{tmp} 还在，先看看它")
    out.mkdir(parents=True, exist_ok=True)
    full(build, tmp)
    squeeze(tmp, out / f"曲水-{version()}-完整版.zip", "Qushui/")
    shutil.rmtree(tmp)


def update(build, out):
    tmp = out / "tmp-app"
    if tmp.exists():
        raise SystemExit(f"{tmp} 还在，先看看它")
    program(build, tmp)
    squeeze(tmp, out / f"曲水-{version()}.zip", "app/")
    shutil.rmtree(tmp)


if __name__ == "__main__":
    what, out, build = sys.argv[1], pathlib.Path(sys.argv[2]).resolve(), pathlib.Path(sys.argv[sys.argv.index("--from") + 1]).resolve()
    {"dir": full, "pack": pack, "update": update, "exe": exe}[what](*((build, out)))
