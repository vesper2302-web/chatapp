# 曲水：设计与约定

一台 Windows 电脑当主机，其他设备打开同一个网页客户端。一条水、一只杯、几个席位：你说一句，点亮的 AI 依次接着说。

## 目录

```
qushui/
  hub/      主机程序（Python 3.12，aiohttp + sqlite3）
  web/      客户端（原生 JS 模块，无构建步骤）
  host/     Windows 窗口和托盘（C# / WebView2，用系统自带的 csc 编译）
  tools/    编译外壳、装成一套、打完整压缩包和更新包（build.py）
  tests/    模拟的 AI 服务和四套接口测试；show.py 开一份连着模拟 AI 的试用主机
```

装好之后（默认 `C:\Users\<你>\Qushui`）：

```
Qushui.exe        窗口 + 托盘，负责拉起和看护主机
bin/              窗口要用的 WebView2 组件
app/              hub + web + host + version.json，更新只换这里
runtime/          自带的 Python 和依赖，不动系统
models/           语音识别模型
data/             qushui.db、media/、secrets.bin（DPAPI 加密）、logs/、backups/
source/           这个仓库的完整一份，以后从这里改
```

## 进程

- `Qushui.exe`：单实例。确认主机在跑，没有就拉起；关窗口只是收进托盘；托盘「退出」才停主机。`--hidden` 只启动不弹窗（开机自启用）。
- 主机：`runtime\pythonw.exe -m hub`，只听 `127.0.0.1:8787`。局域网模式打开时另开 `0.0.0.0:8788`。端口被占就换一个，并记住，下次还用它；Tailscale 的转发跟着改。
- 主机退出码：0 正常退出，75 请重新拉起我，3 同一份数据已有主机在跑，1 出错。连着四次起不来，窗口里显示原因和日志。
- 更新：更新包解到 `app.new`，写 `update.json`，以 75 退出；外壳把 `app` 换成 `app.old`、`app.new` 换成 `app` 再拉起。新版起不来就换回去并告诉用户；换好还没跑过就断了电，下次启动仍算试用。`app/host` 里带着新的 `Qushui.exe`，外壳下次启动时换上。

## 数据

SQLite，WAL，每次提交都落盘（`synchronous=FULL`）：`rev` 发出去就不能再退回来。会同步的行（ais / convs / msgs / files）都带全局递增的 `rev`。

- `msgs`：`id, conv, round, seq, by('me'|ai|'topic'), text, quote, files, state('ok'|'wait'|'skip'), label, note, err, at, gone, rev`。`round` 等于这一轮我那句话的 id。
- 删除是墓碑（`gone=1`），30 分钟内可撤销，之后清掉正文和文件。
- 客户端记住自己的 `rev`，连上后要「大于它的全部变化」。每个会话另有 `low`：从这个 seq 往后是完整的，往前的按需取。
- 命令走 `POST /api/do`，带客户端生成的 id，重复提交只执行一次。

## 接力

- 每个会话同一时刻只有一个任务：按席位顺序一位一位来，占位行 `state=wait`，`label` 说明在做什么。
- 中途再发一句：取消还没说完的那位，新开一轮，按现在的席位重新来，都能看到新的话。
- 网络错误、429、5xx：退避重试，`label=正在重连`；最终失败 `state=skip`，写人话原因，其余继续。后面还有人等着时只等 40 秒左右，没人等时最多等将近三分钟。
- 主机重启后，未完成的任务接着做。
- 回答对外总是整条。对供应商用流式，只为尽早发现断线。

## 上下文

- 从最近一次「新话题」之后开始。自己的话是 assistant，别人的话作为 user 文本并标名字。
- 图片原图直给（长边压到 2048），较早的轮次只留文字占位。
- 文件：GPT 收 PDF/表格原件，带图的 Word/PPT 先转 PDF；Gemini 收原件；DeepSeek 用文档解析，表格转文字；兼容接口给文字加页面图。
- 视频：原片只给 Gemini，它写带时间点的笔记；主机按时间点截图；其他人读笔记看图。没有 Gemini 时用字幕或本机听写加均匀截图。笔记里记着当时缺什么（`lone` 没有 Gemini、`deaf` 没装听写、`until` Gemini 一时没接上），补齐后「重新回答」会再看一遍；早先发的视频不会让后面的话等着。
- 耗时的活（取视频、换格式、Office 转 PDF、换登录令牌）都是独立的任务，几处同时要就等同一份；有人按了停下，只是不再等它，不会弄坏别人要用的那份。
- 视频链接：常见网站按名单直接认；其他网址先问 yt-dlp 有没有专门的办法，有才去看一眼那一页，真有视频才变成卡片（`link.look`）。没来得及确认就发出去的，文件行带 `maybe`，接力开始前等它有结果；不是视频就撤掉卡片，网址照旧是一行字。取下来的是 480p 左右、到处能放的格式。

## 信任边界

- `127.0.0.1` / `localhost`：可信。检查 Host、Origin，防止别的网页借道。
- `tailscale serve`：只认身份头里和本机同一个登录名的人。名字对不上时会再问一次 Tailscale，它一时不答话就按原来的。
- 局域网：要配对码换来的设备令牌。
- 密钥只存在主机，接口只回「填过 / 没填」。

## 客户端

- 静态资源带版本号路径 `/a/<版本>/…`，主机换版本后客户端自动换。
- 发送后我的话停在靠上位置，回答往下展开；落在屏幕外的用小药丸提示，点了到开头。
- 三种动效：水流、涟漪、平移。`prefers-reduced-motion` 全部关掉。
- 单一色相「影青」+ 墨；朱色只用于删除和断线。

## 改代码与测试

四套测试都对着 `tests/mock.py` 里的模拟服务，不碰真的 AI，也不碰 `data`。在安装目录里打开 PowerShell：

```powershell
$env:QUSHUI_TMP = (New-Item -ItemType Directory "$env:TEMP\qushui-test" -Force).FullName   # 放临时数据
$env:QUSHUI_MODELS = "$PWD\models"                                                        # 听写那套要用
.\runtime\python.exe -B source\tests\test_talk.py      # 还有 test_files、test_voice、test_doors
.\runtime\python.exe -B source\tests\show.py 8931      # 开一份连着模拟 AI 的试用主机，浏览器打开 http://127.0.0.1:8931
```

都通过以后，把 `source\version.json` 的版本号加一，照 `tools/build.py` 开头的写法打更新包，拖进聊天窗口。

## 供应商接口（2026-12-24 核对）

- OpenAI：`POST /v1/responses`，`store:false, stream:true`。订阅登录用 `dynamic_agent_client` 首次注册，回调 `http://127.0.0.1:<port>/auth/callback`，不能带 temperature、max_output_tokens 等字段。
- Gemini：`POST /v1beta/interactions?alt=sse`，`Api-Revision: 2026-05-20`，`store:false`，历史用 `user_input` / `model_output` 步骤；不行就退回 `streamGenerateContent`。
- 兼容接口：`{base}/chat/completions` 和 `{base}/models`。Claude 列模型要用 `x-api-key`，OpenRouter 的模型列表是公开的，密钥另到 `/key` 核对。
- DeepSeek：`POST /chat/completions`；文档走 `POST /files`（`purpose=rich_layout_recognition`，purpose 要在 file 前面）。
