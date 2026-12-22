#!/usr/bin/env node
/**
 * 星语 v2 / v2.1 离线语音识别模型一键下载器（Windows / macOS / Linux）
 *
 * 用法：
 *   node tools/download-voice-models.mjs                   # 默认下载 SenseVoice-Small（~158 MB，中英日韩粤极速识别）
 *   node tools/download-voice-models.mjs --model qwen3     # 下载 Qwen3-ASR-0.6B-int8（~838 MB，高精度热词）
 *   node tools/download-voice-models.mjs --model all       # 同时下载两套离线模型
 *   node tools/download-voice-models.mjs --check           # 仅检查本地模型与 Python 依赖状态
 *   node tools/download-voice-models.mjs --install-deps    # 检查并安装 sherpa-onnx / edge-tts
 *   node tools/download-voice-models.mjs --mirror https://gh-proxy.com/   # 使用 GitHub 加速前缀
 */
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, statSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = resolve(__dirname, '..')
const MODELS_DIR = join(ROOT_DIR, 'data', 'models')

const MODELS = {
  sensevoice: {
    id: 'sensevoice',
    title: 'SenseVoice-Small (中/英/日/韩/粤，推荐默认，约 158 MB)',
    dirName: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09',
    archiveName: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09.tar.bz2',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09.tar.bz2',
    requiredFiles: ['model.int8.onnx', 'tokens.txt'],
  },
  qwen3: {
    id: 'qwen3',
    title: 'Qwen3-ASR-0.6B-int8 (高精度热词识别，约 838 MB)',
    dirName: 'sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25',
    archiveName: 'sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2',
    requiredFiles: ['conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx', 'tokenizer/vocab.json'],
  },
}

function parseArgs(argv) {
  const opts = {
    model: 'sensevoice',
    check: false,
    force: false,
    installDeps: false,
    interactive: false,
    mirror: (process.env.XINGYU_GH_MIRROR || '').trim(),
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--check' || a === '-c') opts.check = true
    else if (a === '--force' || a === '-f') opts.force = true
    else if (a === '--install-deps') opts.installDeps = true
    else if (a === '--interactive' || a === '-i') opts.interactive = true
    else if (a === '--model' || a === '-m') opts.model = String(argv[++i] || 'sensevoice').toLowerCase()
    else if (a.startsWith('--model=')) opts.model = a.slice('--model='.length).toLowerCase()
    else if (a === '--mirror') opts.mirror = String(argv[++i] || '').trim()
    else if (a.startsWith('--mirror=')) opts.mirror = a.slice('--mirror='.length).trim()
    else if (a === '--help' || a === '-h') {
      console.log([
        '星语离线语音模型一键下载工具',
        '',
        '参数：',
        '  --model <sensevoice|qwen3|all>  选择要下载的模型（默认 sensevoice）',
        '  --check                         仅检查本地模型与 Python 依赖状态',
        '  --install-deps                  同时检查并安装 sherpa-onnx 与 edge-tts',
        '  --mirror <URL前缀>              可选 GitHub 加速镜像前缀（也可用环境变量 XINGYU_GH_MIRROR）',
        '  --force                         强制重新下载并覆盖已有模型',
      ].join('\n'))
      process.exit(0)
    }
  }
  return opts
}

function isModelReady(spec) {
  const dir = join(MODELS_DIR, spec.dirName)
  return spec.requiredFiles.every((rel) => {
    const p = join(dir, rel)
    return existsSync(p) && statSync(p).size > 0
  })
}

function resolvePython() {
  if (process.env.XINGYU_VOICE_PYTHON && existsSync(process.env.XINGYU_VOICE_PYTHON)) {
    return { bin: process.env.XINGYU_VOICE_PYTHON, args: [] }
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || ''
    const candidates = [
      localAppData && join(localAppData, 'Programs', 'Python', 'Python312', 'python.exe'),
      'C:\\Python312\\python.exe',
      localAppData && join(localAppData, 'Programs', 'Python', 'Python311', 'python.exe'),
      'C:\\Python311\\python.exe',
    ].filter(Boolean)
    for (const c of candidates) {
      if (existsSync(c)) return { bin: c, args: [] }
    }
    const pyCheck = spawnSync('py', ['-3.12', '--version'], { stdio: 'ignore' })
    if (pyCheck.status === 0) return { bin: 'py', args: ['-3.12'] }
    return { bin: 'python', args: [] }
  }
  return { bin: 'python3', args: [] }
}

function checkPythonDeps() {
  const py = resolvePython()
  const res = spawnSync(
    py.bin,
    [...py.args, '-c', 'import importlib.util, json; print(json.dumps({m: bool(importlib.util.find_spec(m)) for m in ["sherpa_onnx", "edge_tts"]}))'],
    { encoding: 'utf8' },
  )
  if (res.status !== 0) return { pythonOk: false, py, modules: { sherpa_onnx: false, edge_tts: false } }
  try {
    return { pythonOk: true, py, modules: JSON.parse(res.stdout.trim()) }
  } catch {
    return { pythonOk: true, py, modules: { sherpa_onnx: false, edge_tts: false } }
  }
}

function runInherit(bin, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, args, { stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0) resolvePromise()
      else reject(new Error(`${bin} exited with code ${code}`))
    })
  })
}

async function downloadFile(url, destPath) {
  const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl'
  const hasCurl = spawnSync(curlBin, ['--version'], { stdio: 'ignore' }).status === 0
  if (hasCurl) {
    // Support resume (-C -) and retries with live progress bar
    await runInherit(curlBin, ['-fL', '--retry', '3', '--retry-delay', '2', '-C', '-', '-o', destPath, url])
    return
  }
  const resp = await fetch(url, { redirect: 'follow' })
  if (!resp.ok || !resp.body) {
    throw new Error(`HTTP ${resp.status} 下载失败: ${url}`)
  }
  const total = Number(resp.headers.get('content-length') || 0)
  let downloaded = 0
  let lastPct = -1
  const webStream = resp.body
  const nodeStream = Readable.fromWeb(webStream)
  nodeStream.on('data', (chunk) => {
    downloaded += chunk.length
    if (total > 0) {
      const pct = Math.floor((downloaded / total) * 100)
      if (pct !== lastPct && pct % 5 === 0) {
        lastPct = pct
        const mb = (downloaded / 1024 / 1024).toFixed(1)
        const totalMb = (total / 1024 / 1024).toFixed(1)
        process.stdout.write(`\r  下载进度: ${pct}% (${mb} / ${totalMb} MB)`)
      }
    }
  })
  await pipeline(nodeStream, createWriteStream(destPath))
  process.stdout.write('\n')
}

async function extractTarBz2(archivePath, targetDir) {
  const tarBin = process.platform === 'win32' ? 'tar.exe' : 'tar'
  const tarCheck = spawnSync(tarBin, ['--version'], { stdio: 'ignore' })
  if (tarCheck.status === 0) {
    await runInherit(tarBin, ['-xjf', archivePath, '-C', targetDir])
    return
  }
  const py = resolvePython()
  await runInherit(py.bin, [
    ...py.args,
    '-c',
    'import sys, tarfile; tarfile.open(sys.argv[1], "r:bz2").extractall(sys.argv[2])',
    archivePath,
    targetDir,
  ])
}

function buildDownloadUrl(baseUrl, mirror) {
  if (!mirror) return baseUrl
  const prefix = mirror.endsWith('/') ? mirror : `${mirror}/`
  return `${prefix}${baseUrl}`
}

async function installModel(spec, opts) {
  if (!opts.force && isModelReady(spec)) {
    console.log(`[跳过] 已存在完整模型：${spec.dirName}`)
    return
  }
  await mkdir(MODELS_DIR, { recursive: true })
  const archivePath = join(MODELS_DIR, spec.archiveName)
  const url = buildDownloadUrl(spec.url, opts.mirror)
  console.log(`\n==> 正在下载：${spec.title}`)
  console.log(`    地址：${url}`)
  console.log(`    目录：${MODELS_DIR}`)
  await downloadFile(url, archivePath)

  console.log(`==> 正在解压：${spec.archiveName} ...`)
  await extractTarBz2(archivePath, MODELS_DIR)

  if (!isModelReady(spec)) {
    throw new Error(`解压后未找到预期模型文件（${spec.dirName}），请检查磁盘空间或网络后重试。`)
  }
  await rm(archivePath, { force: true })
  console.log(`[完成] 模型就绪：${join(MODELS_DIR, spec.dirName)}`)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  console.log(`星语语音模型目录：${MODELS_DIR}`)

  const pyStatus = checkPythonDeps()
  console.log('\n[当前状态检查]')
  for (const spec of Object.values(MODELS)) {
    console.log(`  - ${spec.id.padEnd(10)} : ${isModelReady(spec) ? '已安装 ✓' : '未安装'} (${spec.dirName})`)
  }
  console.log(`  - sherpa_onnx: ${pyStatus.modules.sherpa_onnx ? '已安装 ✓' : '未安装（pip install sherpa-onnx）'}`)
  console.log(`  - edge_tts   : ${pyStatus.modules.edge_tts ? '已安装 ✓' : '未安装（pip install edge-tts）'}`)

  if (opts.interactive) {
    console.log('\n========================================================')
    console.log('  星语离线语音识别模型 · 一键下载菜单')
    console.log('========================================================')
    console.log('  [1] 下载 SenseVoice-Small（推荐默认，约 158 MB，极速）')
    console.log('  [2] 下载 Qwen3-ASR-0.6B-int8（高精度热词，约 838 MB）')
    console.log('  [3] 同时下载两套模型 + 自动安装 Python 语音依赖')
    console.log('  [4] 仅检查状态（不下载）')
    console.log('========================================================')
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    const raw = (await rl.question('请输入选项编号（直接回车默认选 1）: ')).trim()
    rl.close()
    const choice = raw || '1'
    if (choice === '1') {
      opts.model = 'sensevoice'
      opts.installDeps = true
    } else if (choice === '2') {
      opts.model = 'qwen3'
      opts.installDeps = true
    } else if (choice === '3') {
      opts.model = 'all'
      opts.installDeps = true
    } else if (choice === '4') {
      return
    } else {
      throw new Error(`无效选项：${choice}`)
    }
  }

  if (opts.check) {
    return
  }

  if (opts.installDeps) {
    const missing = []
    if (!pyStatus.modules.sherpa_onnx) missing.push('sherpa-onnx')
    if (!pyStatus.modules.edge_tts) missing.push('edge-tts')
    if (missing.length) {
      console.log(`\n==> 正在安装 Python 语音依赖：${missing.join(' ')}`)
      await runInherit(pyStatus.py.bin, [...pyStatus.py.args, '-m', 'pip', 'install', ...missing])
    } else {
      console.log('\n[跳过] Python 语音依赖（sherpa-onnx / edge-tts）均已安装。')
    }
  }

  const targets =
    opts.model === 'all'
      ? [MODELS.sensevoice, MODELS.qwen3]
      : opts.model === 'qwen3' || opts.model === 'qwen'
        ? [MODELS.qwen3]
        : [MODELS.sensevoice]

  for (const spec of targets) {
    await installModel(spec, opts)
  }

  console.log('\n全部完成！重新启动星语网关即可自动加载离线语音识别模型。')
}

main().catch((err) => {
  console.error(`\n[失败] ${err?.message || err}`)
  console.error('提示：如访问 GitHub 较慢，可开启代理或运行：node tools/download-voice-models.mjs --mirror https://gh-proxy.com/')
  process.exit(1)
})
