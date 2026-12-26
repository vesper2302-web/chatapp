import { execFile, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { promisify } from 'node:util'
import { inflateRawSync } from 'node:zlib'

const execFileAsync = promisify(execFile)
const DETECT_CACHE_TTL_MS = 10 * 60_000
const CLI_COMMANDS = ['codex', 'agy', 'gemini', 'dsh', 'ollama', 'lms', 'deepseek', 'claude', 'opencode']

const ANSI_PATTERN = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007|\r/g
const NON_RETRYABLE_CLI_ERROR = /已停止生成|本机未检测到|not logged in|authentication required|unauthorized|invalid api key|permission denied|\b(401|403)\b/i
const TRANSIENT_CLI_ERROR = /\bEOF\b|unexpected\s+eof|eligibility check failed|tls handshake timeout|context deadline exceeded|econnreset|econnrefused|etimedout|eai_again|enetunreach|ehostunreach|epipe|socket hang up|connection reset|connection closed|broken pipe|network error|fetch failed|\b(429|502|503|504)\b|rate limit|too many requests|service unavailable|temporarily unavailable|overloaded|try again|internal error/i

export function isTransientCliError(errorOrMessage) {
  const text = String(errorOrMessage instanceof Error ? errorOrMessage.message : (errorOrMessage ?? ''))
  if (!text || NON_RETRYABLE_CLI_ERROR.test(text)) return false
  return TRANSIENT_CLI_ERROR.test(text)
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('已停止生成'))
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('已停止生成'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export const PROVIDER_DEFAULTS = {
  chatgpt: {
    label: 'ChatGPT (GPT)',
    cliCommand: 'codex',
    cliOptions: [
      { command: 'codex', label: 'Codex CLI (OpenAI 本地 CLI)' },
      { command: 'custom', label: '自定义 CLI 命令' },
    ],
    apiBaseUrl: 'https://api.openai.com/v1',
    apiModel: 'gpt-4.1-mini',
    webPlaceholder: '可粘贴 ChatGPT 项目/对话链接（如 chatgpt.com/g/g-p-.../c/...），留空用默认',
  },
  gemini: {
    label: 'Gemini',
    cliCommand: 'agy',
    cliOptions: [
      { command: 'agy', label: 'Antigravity CLI (agy · Gemini)' },
      { command: 'gemini', label: 'Gemini CLI (gemini)' },
      { command: 'custom', label: '自定义 CLI 命令' },
    ],
    apiBaseUrl: 'https://generativelanguage.googleapis.com',
    apiModel: 'gemini-2.5-flash',
    webPlaceholder: '可粘贴 Gemini 已开启 Skill 的对话链接（如 gemini.google.com/app/...），留空用默认',
  },
  deepseek: {
    label: 'DeepSeek',
    cliCommand: 'dsh',
    cliModel: 'headless',
    cliOptions: [
      { command: 'dsh', label: 'DSH CLI (DeepSeek Harness · headless)' },
      { command: 'ollama', label: 'Ollama CLI (ollama run deepseek-r1)' },
      { command: 'lms', label: 'LM Studio CLI / 本地服务 (lms)' },
      { command: 'deepseek', label: 'DeepSeek CLI (deepseek)' },
      { command: 'opencode', label: 'OpenCode CLI (opencode)' },
      { command: 'claude', label: 'Claude Code CLI (claude)' },
      { command: 'custom', label: '自定义 CLI 命令' },
    ],
    apiBaseUrl: 'https://api.deepseek.com/v1',
    apiModel: 'deepseek-chat',
    webPlaceholder: '可粘贴 DeepSeek 网页对话链接（如 chat.deepseek.com/...），留空用默认',
  },
  dsh: {
    label: 'DeepSeek Harness (DSH)',
    cliCommand: 'dsh',
    cliModel: 'headless',
    cliOptions: [
      { command: 'dsh', label: 'DSH CLI (dsh --profile headless)' },
      { command: 'custom', label: '自定义 CLI 命令' },
    ],
    apiBaseUrl: 'https://api.deepseek.com/v1',
    apiModel: 'deepseek-chat',
    webPlaceholder: '可粘贴 DeepSeek 网页对话链接（如 chat.deepseek.com/...），留空用默认',
  },
}

let cachedDetection = null
let cachedAt = 0
let inFlightDetection = null

export function buildCliEnv(baseEnv = process.env) {
  const home = homedir()
  const out = { ...baseEnv }
  const existingPaths = []
  for (const k of Object.keys(out)) {
    if (k.toLowerCase() === 'path') {
      if (out[k]) existingPaths.push(String(out[k]))
      delete out[k]
    }
  }
  if (process.platform === 'win32') {
    const sep = ';'
    const current = existingPaths.join(sep).split(sep).filter(Boolean)
    const extra = [
      join(home, 'AppData', 'Roaming', 'npm'),
      join(home, 'AppData', 'Local', 'agy', 'bin'),
      join(home, 'AppData', 'Local', 'Programs', 'Ollama'),
      join(home, '.lmstudio', 'bin'),
      join(home, '.local', 'bin'),
      'C:\\Program Files\\nodejs',
    ]
    const merged = []
    for (const dir of [...current, ...extra]) {
      const trimmed = dir.trim()
      if (!trimmed) continue
      if (!merged.some(item => item.toLowerCase() === trimmed.toLowerCase()) && (current.includes(dir) || existsSync(trimmed))) {
        merged.push(trimmed)
      }
    }
    return { ...out, PATH: merged.join(sep), NO_COLOR: '1' }
  }

  const sep = ':'
  const current = existingPaths.join(sep).split(sep).filter(Boolean)
  const extra = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    join(home, '.local', 'bin'),
    join(home, '.opencode', 'bin'),
    join(home, '.gemini', 'antigravity-cli', 'bin'),
    join(home, '.antigravity-ide', 'antigravity-ide', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.fnm', 'current', 'bin'),
    join(home, '.lmstudio', 'bin'),
    '/Applications/Antigravity.app/Contents/Resources/app/bin',
  ]
  const nvmDir = join(home, '.nvm', 'versions', 'node')
  try {
    if (existsSync(nvmDir)) {
      const latest = readdirSync(nvmDir).filter(d => d.startsWith('v')).sort().reverse()[0]
      if (latest) extra.unshift(join(nvmDir, latest, 'bin'))
    }
  } catch {
    // ignore nvm scan errors
  }
  const merged = [...current]
  for (const dir of extra) {
    if (!merged.includes(dir) && existsSync(dir)) merged.push(dir)
  }
  return { ...out, PATH: merged.join(sep), NO_COLOR: '1' }
}

function findExecutableInPathDirs(cmd, env) {
  const sep = process.platform === 'win32' ? ';' : ':'
  const rawPath = String(env?.PATH || env?.Path || '')
  const dirs = rawPath.split(sep).map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean)
  if (!dirs.length) return null
  if (process.platform === 'win32') {
    const hasExt = /\.(exe|cmd|bat|com)$/i.test(cmd)
    const exts = hasExt ? [''] : ['.exe', '.cmd', '.bat', '']
    for (const ext of exts) {
      for (const dir of dirs) {
        const candidate = join(dir, `${cmd}${ext}`)
        if (existsSync(candidate)) return candidate
      }
    }
    return null
  }
  for (const dir of dirs) {
    const candidate = join(dir, cmd)
    if (existsSync(candidate)) return candidate
  }
  return null
}

export function resolveCliBinary(cmd, env = buildCliEnv()) {
  const clean = String(cmd || '').trim()
  if (!clean) return null
  if ((clean.includes('/') || clean.includes('\\')) && existsSync(clean)) return clean
  const direct = findExecutableInPathDirs(clean, env)
  if (direct) return direct
  const cachedPath = cachedDetection?.tools?.[clean.toLowerCase()]?.path
  if (cachedPath && existsSync(cachedPath)) return cachedPath
  try {
    const finder = process.platform === 'win32' ? 'where.exe' : 'which'
    const out = execFileSync(finder, [clean], {
      encoding: 'utf8',
      timeout: 3500,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const lines = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    if (!lines.length) return null
    if (process.platform === 'win32') {
      return (
        lines.find(p => p.toLowerCase().endsWith('.exe')) ||
        lines.find(p => p.toLowerCase().endsWith('.cmd')) ||
        lines.find(p => p.toLowerCase().endsWith('.bat')) ||
        lines[0]
      )
    }
    return lines[0]
  } catch {
    return null
  }
}

export function parseCliVersionOutput(raw) {
  const lines = String(raw || '')
    .replace(ANSI_PATTERN, '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
  if (!lines.length) return ''
  for (const line of lines) {
    const clientMatch = line.match(/client version is\s+([0-9A-Za-z._-]+)/i)
    if (clientMatch) return clientMatch[1].slice(0, 80)
  }
  const nonWarning = lines.find(l => !/^warning\s*:/i.test(l))
  return (nonWarning || lines[0]).slice(0, 80)
}

function probeVersion(binPath, env) {
  if (!binPath) return ''
  try {
    const isWinScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath)
    const out = isWinScript
      ? execFileSync('cmd.exe', ['/d', '/c', binPath, '--version'], {
          encoding: 'utf8',
          timeout: 4000,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : execFileSync(binPath, ['--version'], {
          encoding: 'utf8',
          timeout: 4000,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
    return parseCliVersionOutput(out)
  } catch {
    return ''
  }
}

function buildDetectionResult(tools) {
  return {
    checkedAt: Date.now(),
    tools,
    providers: {
      chatgpt: {
        recommendedCli: tools.codex.available ? 'codex' : '',
        available: tools.codex.available,
        cli: tools.codex,
      },
      gemini: {
        recommendedCli: tools.agy.available ? 'agy' : (tools.gemini.available ? 'gemini' : ''),
        available: tools.agy.available || tools.gemini.available,
        cli: tools.agy.available ? tools.agy : tools.gemini,
      },
      deepseek: {
        recommendedCli: tools.dsh.available
          ? 'dsh'
          : (tools.deepseek.available
              ? 'deepseek'
              : (tools.lms.available ? 'lms' : (tools.ollama.available ? 'ollama' : (tools.opencode.available ? 'opencode' : '')))),
        available: tools.dsh.available || tools.deepseek.available || tools.ollama.available || tools.lms.available || tools.opencode.available,
        cli: tools.dsh.available ? tools.dsh : (tools.deepseek.available ? tools.deepseek : (tools.lms.available ? tools.lms : tools.ollama)),
      },
      dsh: {
        recommendedCli: tools.dsh.available ? 'dsh' : '',
        available: tools.dsh.available,
        cli: tools.dsh,
      },
    },
  }
}

async function resolveCliBinaryAsync(cmd, env) {
  const clean = String(cmd || '').trim()
  if (!clean) return null
  if ((clean.includes('/') || clean.includes('\\')) && existsSync(clean)) return clean
  const direct = findExecutableInPathDirs(clean, env)
  if (direct) return direct
  try {
    const finder = process.platform === 'win32' ? 'where.exe' : 'which'
    const { stdout } = await execFileAsync(finder, [clean], {
      encoding: 'utf8',
      timeout: 3500,
      env,
      windowsHide: true,
    })
    const lines = String(stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    if (!lines.length) return null
    if (process.platform === 'win32') {
      return (
        lines.find(p => p.toLowerCase().endsWith('.exe')) ||
        lines.find(p => p.toLowerCase().endsWith('.cmd')) ||
        lines.find(p => p.toLowerCase().endsWith('.bat')) ||
        lines[0]
      )
    }
    return lines[0]
  } catch {
    return null
  }
}

async function probeVersionAsync(binPath, env) {
  if (!binPath) return ''
  try {
    const isWinScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath)
    const { stdout, stderr } = isWinScript
      ? await execFileAsync('cmd.exe', ['/d', '/c', binPath, '--version'], {
          encoding: 'utf8',
          timeout: 4000,
          env,
          windowsHide: true,
        })
      : await execFileAsync(binPath, ['--version'], {
          encoding: 'utf8',
          timeout: 4000,
          env,
          windowsHide: true,
        })
    return parseCliVersionOutput(stdout || stderr)
  } catch {
    return ''
  }
}

export async function detectLocalClisAsync({ force = false } = {}) {
  if (!force && cachedDetection) {
    if (Date.now() - cachedAt >= DETECT_CACHE_TTL_MS && !inFlightDetection) {
      void detectLocalClisAsync({ force: true }).catch(() => {})
    }
    return cachedDetection
  }
  if (!force && inFlightDetection) return inFlightDetection
  const run = (async () => {
    const env = buildCliEnv()
    const entries = await Promise.all(
      CLI_COMMANDS.map(async cmd => {
        const binPath = await resolveCliBinaryAsync(cmd, env)
        const version = binPath ? await probeVersionAsync(binPath, env) : ''
        return [cmd, { command: cmd, available: Boolean(binPath), path: binPath || '', version }]
      }),
    )
    const tools = Object.fromEntries(entries)
    cachedDetection = buildDetectionResult(tools)
    cachedAt = Date.now()
    return cachedDetection
  })()
  inFlightDetection = run
  try {
    return await run
  } finally {
    if (inFlightDetection === run) inFlightDetection = null
  }
}

export function detectLocalClis({ force = false, withVersions = false } = {}) {
  if (!force && cachedDetection) {
    if (Date.now() - cachedAt >= DETECT_CACHE_TTL_MS && !inFlightDetection) {
      void detectLocalClisAsync({ force: true }).catch(() => {})
    }
    return cachedDetection
  }
  const env = buildCliEnv()
  const tools = {}
  for (const cmd of CLI_COMMANDS) {
    const binPath = resolveCliBinary(cmd, env)
    tools[cmd] = {
      command: cmd,
      available: Boolean(binPath),
      path: binPath || '',
      version: (withVersions && binPath) ? probeVersion(binPath, env) : '',
    }
  }
  const fastResult = buildDetectionResult(tools)
  cachedDetection = fastResult
  cachedAt = Date.now()
  if (!withVersions && !inFlightDetection) {
    // Warm full version metadata asynchronously without ever blocking cold boot
    void detectLocalClisAsync({ force: true }).catch(() => {})
  }
  return fastResult
}

export function splitCommandArgs(raw) {
  const input = String(raw || '').trim()
  if (!input) return []
  const args = []
  let current = ''
  let quote = ''
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quote) {
      if (ch === quote) quote = ''
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) args.push(current)
  return args
}

export function buildRoleTranscriptPrompt({ role, chatName, roles = [], messages = [], userMessage, userMessages, replyToMessage }) {
  const batch = (Array.isArray(userMessages) && userMessages.length ? userMessages : [userMessage]).filter(Boolean)
  const batchIds = new Set(batch.map(m => m.id).filter(Boolean))
  const partnerNames = roles.filter(r => r.id !== role.id).map(r => r.name).filter(Boolean)
  const lines = []
  if (role.systemPrompt && role.systemPrompt.trim()) {
    lines.push(`【角色设定】\n你是「${role.name}」。${role.systemPrompt.trim()}`)
  } else {
    lines.push(`【角色设定】\n你是星语群聊「${chatName || '星语群聊'}」中的成员「${role.name}」。请用自然、真诚、口语化的中文回复，不要输出无关的系统说明或前缀标签。`)
  }
  if (partnerNames.length) {
    lines.push(`当前群聊成员还有：${partnerNames.join('、')}，以及用户（我）。`)
  }
  // v3: Cut off older AI context after the most recent 「新话题」 divider (inspired by Qushui)
  let topicStartIdx = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m && m.type === 'topic' && !batchIds.has(m.id)) {
      topicStartIdx = i + 1
      break
    }
  }
  const recent = messages
    .slice(topicStartIdx)
    .filter(m => m && m.type !== 'topic' && !batchIds.has(m.id) && m.status !== 'pending' && m.status !== 'error' && (String(m.content || '').trim() || m.attachments?.length))
    .slice(-16)
  if (recent.length) {
    lines.push('\n【最近群聊记录】')
    for (const msg of recent) {
      const speaker = msg.type === 'user' ? '用户' : (msg.roleName || msg.roleId || '伙伴')
      const body = String(msg.content || '').trim()
      const fileNames = (msg.attachments || []).filter(a => a.type === 'file').map(a => a.fileName).filter(Boolean)
      const imgCount = (msg.attachments || []).filter(a => a.type === 'image').length
      const suffix = [
        fileNames.length ? `[附带文件: ${fileNames.join(', ')}]` : '',
        imgCount ? `[附带 ${imgCount} 张图片]` : '',
      ].filter(Boolean).join(' ')
      lines.push(`${speaker}：${[body, suffix].filter(Boolean).join(' ')}`)
    }
  }
  if (replyToMessage && (replyToMessage.content || replyToMessage.attachments?.length)) {
    const refAuthor = replyToMessage.type === 'user' ? '用户' : (replyToMessage.roleName || '伙伴')
    const refFiles = (replyToMessage.attachments || []).filter(a => a.type === 'file').map(a => a.fileName).filter(Boolean)
    const refText = [String(replyToMessage.content || '').trim(), refFiles.length ? `[附带文件: ${refFiles.join(', ')}]` : ''].filter(Boolean).join(' ')
    lines.push(`\n【用户引用的消息】\n${refAuthor}：${refText}`)
  }
  if (batch.length > 1) {
    lines.push(`\n【用户连续发送的最新消息（共 ${batch.length} 条，请综合一起理解并统一回复）】`)
    batch.forEach((m, idx) => {
      const t = String(m?.content || '').trim()
      const imgs = (m?.attachments || []).filter(a => a.type === 'image').length
      const fNames = (m?.attachments || []).filter(a => a.type === 'file').map(a => a.fileName).filter(Boolean)
      const fallback = [fNames.length ? `上传了文件：${fNames.join('、')}` : '', imgs ? `发送了 ${imgs} 张图片` : ''].filter(Boolean).join('，')
      lines.push(`${idx + 1}. ${t || `（用户${fallback || '发送了附件'}）`}`)
    })
  } else {
    const primary = batch[0] || userMessage
    const userText = String(primary?.content || '').trim()
    const imgs = (primary?.attachments || []).filter(a => a.type === 'image').length
    const fNames = (primary?.attachments || []).filter(a => a.type === 'file').map(a => a.fileName).filter(Boolean)
    const fallback = [fNames.length ? `上传了文件：${fNames.join('、')}，请阅读并回应` : '', imgs ? `发送了 ${imgs} 张图片` : ''].filter(Boolean).join('，')
    lines.push(`\n【用户最新消息】\n${userText || `（用户${fallback || '发送了附件'}）`}`)
  }
  lines.push(`\n请直接以「${role.name}」的身份回复，不要在开头重复自己的名字。`)
  return lines.join('\n')
}

function imageExtFromMime(mimeType = '', fileName = '') {
  const m = String(mimeType || '').toLowerCase()
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg'
  if (m.includes('webp')) return '.webp'
  if (m.includes('gif')) return '.gif'
  if (m.includes('png')) return '.png'
  const extMatch = String(fileName || '').match(/\.(png|jpe?g|webp|gif)$/i)
  return extMatch ? `.${extMatch[1].toLowerCase()}` : '.png'
}

function materializeImagesInDir(images = [], targetDir) {
  if (!Array.isArray(images) || !images.length) return []
  const saved = []
  images.forEach((img, idx) => {
    const buf = Buffer.isBuffer(img?.buffer)
      ? img.buffer
      : (typeof img?.dataBase64 === 'string' ? Buffer.from(img.dataBase64, 'base64') : null)
    if (!buf || !buf.length) return
    const ext = imageExtFromMime(img.mimeType, img.fileName)
    const filePath = join(targetDir, `image-${idx + 1}${ext}`)
    writeFileSync(filePath, buf)
    saved.push({
      path: filePath,
      mimeType: img.mimeType || 'image/png',
      fileName: img.fileName || `image-${idx + 1}${ext}`,
      buffer: buf,
    })
  })
  return saved
}

const TEXT_FILE_EXTS = new Set([
  '.md', '.markdown', '.txt', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.csv', '.tsv',
  '.xml', '.html', '.htm', '.css', '.scss', '.less', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.java', '.kt', '.swift', '.go', '.rs', '.c', '.cpp', '.cc', '.h', '.hpp', '.cs',
  '.rb', '.php', '.sh', '.bash', '.zsh', '.ps1', '.cmd', '.bat', '.sql', '.log', '.ini',
  '.cfg', '.conf', '.env', '.tex', '.rtf', '.srt', '.vtt', '.svg', '.vue', '.svelte',
  '.gradle', '.properties', '.gitignore', '.dockerfile', '.makefile',
])
const MAX_INLINE_CHARS_PER_FILE = 36_000
const MAX_INLINE_CHARS_TOTAL = 90_000

function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) return new Map()
  let eocdOffset = -1
  const minOffset = Math.max(0, buffer.length - 65_557)
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) return new Map()
  const cdSize = buffer.readUInt32LE(eocdOffset + 12)
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16)
  const entries = new Map()
  let ptr = cdOffset
  const cdEnd = Math.min(buffer.length, cdOffset + cdSize)
  while (ptr + 46 <= cdEnd && buffer.readUInt32LE(ptr) === 0x02014b50) {
    const method = buffer.readUInt16LE(ptr + 10)
    const compSize = buffer.readUInt32LE(ptr + 20)
    const nameLen = buffer.readUInt16LE(ptr + 28)
    const extraLen = buffer.readUInt16LE(ptr + 30)
    const commentLen = buffer.readUInt16LE(ptr + 32)
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42)
    const entryName = buffer.slice(ptr + 46, ptr + 46 + nameLen).toString('utf8')
    ptr += 46 + nameLen + extraLen + commentLen
    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue
    const lNameLen = buffer.readUInt16LE(localHeaderOffset + 26)
    const lExtraLen = buffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen
    const dataEnd = dataStart + compSize
    if (dataEnd > buffer.length) continue
    const compressed = buffer.slice(dataStart, dataEnd)
    try {
      if (method === 0) entries.set(entryName, compressed)
      else if (method === 8) entries.set(entryName, inflateRawSync(compressed))
    } catch {}
  }
  return entries
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
}

function extractOpenXmlText(buffer, ext) {
  const entries = readZipEntries(buffer)
  if (!entries.size) return null
  if (ext === '.docx') {
    const doc = entries.get('word/document.xml')?.toString('utf8')
    if (!doc) return null
    const text = doc
      .replace(/<\/w:p>/g, '\n')
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<[^>]+>/g, '')
    return decodeXmlEntities(text).replace(/\n{3,}/g, '\n\n').trim()
  }
  if (ext === '.pptx') {
    const slideKeys = [...entries.keys()]
      .filter(k => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0))
    if (!slideKeys.length) return null
    const parts = slideKeys.map((k, idx) => {
      const xml = entries.get(k)?.toString('utf8') || ''
      const body = decodeXmlEntities(xml.replace(/<\/a:p>/g, '\n').replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n').trim()
      return body ? `--- 第 ${idx + 1} 页 ---\n${body}` : ''
    }).filter(Boolean)
    return parts.join('\n\n')
  }
  if (ext === '.xlsx') {
    const sharedXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || ''
    const shared = [...sharedXml.matchAll(/<si[\s\S]*?<\/si>/g)].map(m =>
      decodeXmlEntities(m[0].replace(/<[^>]+>/g, '')).trim()
    )
    const sheetKeys = [...entries.keys()]
      .filter(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0))
    if (!sheetKeys.length) return null
    const parts = sheetKeys.map((k, idx) => {
      const xml = entries.get(k)?.toString('utf8') || ''
      const rows = [...xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map(rm => {
        const cells = [...rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].map(cm => {
          const attrs = cm[1] || ''
          const inner = cm[2] || ''
          const isShared = /\bt="s"/.test(attrs)
          const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/)
          if (vMatch) {
            return isShared ? (shared[Number(vMatch[1])] ?? '') : decodeXmlEntities(vMatch[1])
          }
          const tMatch = inner.match(/<t[^>]*>([\s\S]*?)<\/t>/)
          return tMatch ? decodeXmlEntities(tMatch[1]) : ''
        })
        return cells.join('\t').trimEnd()
      }).filter(Boolean)
      return rows.length ? `--- 工作表 ${idx + 1} ---\n${rows.join('\n')}` : ''
    }).filter(Boolean)
    return parts.join('\n\n')
  }
  return null
}

function looksLikeUtf8Text(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return true
  const sampleLen = Math.min(buffer.length, 8192)
  let suspicious = 0
  for (let i = 0; i < sampleLen; i++) {
    const b = buffer[i]
    if (b === 0) return false
    if (b < 7 || (b > 14 && b < 32)) suspicious++
  }
  return suspicious / sampleLen < 0.05
}

const BINARY_FILE_EXTS = new Set([
  '.pdf', '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz',
  '.doc', '.xls', '.ppt', '.odt', '.ods', '.odp', '.epub',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.avif', '.heic', '.tiff',
  '.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac', '.opus',
  '.mp4', '.mov', '.avi', '.mkv', '.webm',
  '.exe', '.dll', '.so', '.dylib', '.dmg', '.apk', '.ipa', '.wasm', '.sqlite', '.db', '.bin',
])

export function extractReadableFileText(buffer, fileName = '', mimeType = '') {
  if (!Buffer.isBuffer(buffer)) return null
  const ext = extname(String(fileName || '')).toLowerCase()
  const mime = String(mimeType || '').toLowerCase()
  if (ext === '.docx' || ext === '.pptx' || ext === '.xlsx') {
    try {
      const extracted = extractOpenXmlText(buffer, ext)
      return extracted || null
    } catch {
      return null
    }
  }
  if (BINARY_FILE_EXTS.has(ext) || mime === 'application/pdf' || mime.startsWith('image/') || mime.startsWith('audio/') || mime.startsWith('video/')) {
    return null
  }
  if (TEXT_FILE_EXTS.has(ext) || mime.startsWith('text/') || mime.includes('json') || mime.includes('xml') || mime.includes('javascript') || mime.includes('yaml') || looksLikeUtf8Text(buffer)) {
    let text = buffer.toString('utf8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    return text
  }
  return null
}

function sanitizeDiskFileName(rawName, fallback) {
  const clean = String(rawName || '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '')
  return clean ? clean.slice(0, 140) : fallback
}

function materializeFilesInDir(files = [], targetDir) {
  if (!Array.isArray(files) || !files.length) return []
  const used = new Set()
  const saved = []
  files.forEach((f, idx) => {
    const buf = Buffer.isBuffer(f?.buffer)
      ? f.buffer
      : (typeof f?.dataBase64 === 'string' ? Buffer.from(f.dataBase64, 'base64') : null)
    if (!buf) return
    let name = sanitizeDiskFileName(f.fileName || f.name, `file-${idx + 1}.bin`)
    if (used.has(name.toLowerCase())) name = `${idx + 1}-${name}`
    used.add(name.toLowerCase())
    const filePath = join(targetDir, name)
    writeFileSync(filePath, buf)
    const extractedText = extractReadableFileText(buf, name, f.mimeType)
    saved.push({
      path: filePath,
      mimeType: f.mimeType || 'application/octet-stream',
      fileName: f.fileName || f.name || name,
      size: buf.length,
      buffer: buf,
      extractedText,
    })
  })
  return saved
}

export function buildFilesPromptSection(savedFiles = [], includeLocalPaths = true) {
  if (!Array.isArray(savedFiles) || !savedFiles.length) return ''
  let remainingBudget = MAX_INLINE_CHARS_TOTAL
  const blocks = []
  savedFiles.forEach((f, idx) => {
    const sizeKb = f.size >= 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} B`
    const header = `${idx + 1}. ${f.fileName} (${sizeKb}${includeLocalPaths && f.path ? `，本地路径: ${f.path}` : ''})`
    if (typeof f.extractedText === 'string') {
      const full = f.extractedText
      if (!full.trim()) {
        blocks.push(`${header}\n（空文件）`)
        return
      }
      const limit = Math.min(MAX_INLINE_CHARS_PER_FILE, remainingBudget)
      if (limit > 200) {
        const snippet = full.length > limit ? full.slice(0, limit) : full
        remainingBudget -= snippet.length
        const truncNote = full.length > limit
          ? `\n…[内容较长已截断，原文件共 ${full.length} 字符${includeLocalPaths && f.path ? `；如需完整细节可直接用文件读取工具查看 ${f.path}` : ''}]`
          : ''
        blocks.push(`${header}\n\`\`\`\n${snippet}${truncNote}\n\`\`\``)
      } else {
        blocks.push(`${header}\n（因总长度限制未内联${includeLocalPaths && f.path ? `，请直接用文件读取工具查看：${f.path}` : ''}）`)
      }
    } else {
      blocks.push(`${header}\n（二进制/富文档文件${includeLocalPaths && f.path ? `，请用文件读取工具直接读取该文件：${f.path}` : '，当前接口不支持直接解析该二进制格式'}）`)
    }
  })
  const hint = includeLocalPaths
    ? '回复时直接自然聊天，不要在正文中暴露临时目录路径或 file:// 链接。'
    : '请基于以上文件内容直接回答用户。'
  return `\n\n【用户上传的附件文件（共 ${savedFiles.length} 个，请结合以下内容回答；${hint}）】\n${blocks.join('\n\n')}`
}

export async function runLocalCli({
  provider = 'chatgpt',
  cliCommand = '',
  cliModel = '',
  cliArgs = '',
  prompt,
  images = [],
  files = [],
  runsDir,
  timeoutMs = 150_000,
  maxRetries = 2,
  retryDelayMs = 1500,
  signal,
  onChunk,
  mcpManager = null,
}) {
  const cmdRaw = String(cliCommand || '').trim()
  let detected = null
  let cmdName = cmdRaw
  if (!cmdRaw || cmdRaw === 'auto') {
    detected = await detectLocalClisAsync()
    cmdName =
      provider === 'dsh'
        ? 'dsh'
        : provider === 'gemini'
          ? (detected.tools.agy.available ? 'agy' : 'gemini')
          : provider === 'deepseek'
            ? (detected.providers.deepseek.recommendedCli || 'dsh')
            : 'codex'
  }
  const lower = cmdName.toLowerCase()

  // Special ergonomic support: LM Studio local server HTTP bridge when user picks `lms`
  if (lower === 'lms' && !cliArgs.trim()) {
    const lmsEndpoint = process.env.LMSTUDIO_BASE_URL || 'http://127.0.0.1:1234/v1'
    try {
      const check = await fetch(`${lmsEndpoint.replace(/\/+$/, '')}/models`, { signal: AbortSignal.timeout(2000) })
      if (check.ok) {
        const data = await check.json().catch(() => ({}))
        const firstModel = cliModel || data?.data?.[0]?.id || 'deepseek-r1'
        return await runHttpApi({
          provider: 'deepseek',
          apiBaseUrl: lmsEndpoint,
          apiKey: 'lm-studio',
          apiModel: firstModel,
          prompt,
          images,
          files,
          timeoutMs,
          signal,
          onChunk,
          providerTag: 'local-cli:lms-http',
          mcpManager,
        })
      }
    } catch {
      // Fall through to binary invocation / clear diagnostic below
    }
  }

  const env = buildCliEnv()
  let binPath = resolveCliBinary(cmdName, env)
  if (!binPath) {
    // If the CLI was previously detected (or its install folder exists, e.g., agy self-updating in AppData\Local\agy\bin),
    // wait quietly up to 25s for the atomic binary replacement to finish instead of failing immediately.
    const wasAvailable = Boolean(cachedDetection?.tools?.[lower]?.available)
    const hasAgyDir = lower === 'agy' && process.platform === 'win32' && existsSync(join(homedir(), 'AppData', 'Local', 'agy', 'bin'))
    if (wasAvailable || hasAgyDir) {
      console.warn(`[cli-wait] ${cmdName} temporarily missing (likely self-updating), waiting up to 25s...`)
      const waitUntil = Date.now() + 25_000
      while (!binPath && Date.now() < waitUntil) {
        await sleepAbortable(1000, signal)
        binPath = resolveCliBinary(cmdName, env)
      }
      if (!binPath) {
        throw new Error(`暂未找到 ${cmdName} 可执行文件（可能正在后台自动更新，请稍后点「重试」）。`)
      }
      console.warn(`[cli-wait] ${cmdName} recovered at ${binPath}`)
    } else {
      throw new Error(`本机未检测到 ${cmdName} CLI。请在电脑安装并登录该工具，或在角色设置中切换为「网页接口」或「HTTP API」。`)
    }
  }

  const baseRuns = runsDir || join(tmpdir(), 'xingyu-v2-cli-runs')
  const taskDir = join(baseRuns, `task-${randomUUID().slice(0, 12)}`)
  mkdirSync(taskDir, { recursive: true })
  const codexOutFile = join(taskDir, 'codex-last.txt')
  const savedImages = materializeImagesInDir(images, taskDir)
  const savedFiles = materializeFilesInDir(files, taskDir)

  const isAgy = lower === 'agy' || lower.endsWith('\\agy.exe') || lower.endsWith('/agy')
  const isGeminiCli = lower === 'gemini' || lower.endsWith('\\gemini.cmd') || lower.endsWith('/gemini')
  const isCodex = lower === 'codex' || lower.endsWith('\\codex.cmd') || lower.endsWith('/codex')
  const isDsh = lower === 'dsh' || lower.endsWith('\\dsh.cmd') || lower.endsWith('/dsh')
  const isOllama = lower === 'ollama' || lower.endsWith('\\ollama.exe') || lower.endsWith('/ollama')
  const isClaude = lower === 'claude' || lower.endsWith('\\claude.exe') || lower.endsWith('/claude')
  const isOpenCode = lower === 'opencode' || lower.endsWith('\\opencode.exe') || lower.endsWith('/opencode')

  let effectivePrompt = prompt
  if (savedImages.length > 0) {
    if (isDsh) {
      detected ??= await detectLocalClisAsync()
    }
    if (isDsh && (detected?.tools?.codex?.available || detected?.tools?.agy?.available)) {
      // DeepSeek CLI (dsh) is text-only; pre-extract visual content with local multimodal CLI so DeepSeek can understand images too
      try {
        const visionCmd = detected.tools.codex.available ? 'codex' : 'agy'
        const visionProvider = visionCmd === 'codex' ? 'chatgpt' : 'gemini'
        const visionRes = await runLocalCli({
          provider: visionProvider,
          cliCommand: visionCmd,
          prompt: '请客观、准确、简明地用中文描述附带图片里的所有文字、画面主体、界面内容和关键细节（只输出描述本身，不要多余寒暄）。',
          images,
          runsDir,
          timeoutMs: Math.min(60_000, timeoutMs),
          signal,
        })
        if (visionRes?.text) {
          effectivePrompt = `${prompt}\n\n【用户附带图片的视觉识别内容（共 ${savedImages.length} 张）】\n${visionRes.text.trim()}`
        }
      } catch {
        // Fallback: keep file paths note below
      }
    } else if (!isCodex) {
      const fileLines = savedImages.map((img, i) => `${i + 1}. ${img.path}`).join('\n')
      effectivePrompt = `${prompt}\n\n【用户附带的图片文件（共 ${savedImages.length} 张，请务必先用文件读取工具直接查看以下图片内容再回答；回复时直接自然聊天，不要在正文中输出本地路径或 file:// 链接）】\n${fileLines}`
    }
  }
  if (savedFiles.length > 0) {
    effectivePrompt += buildFilesPromptSection(savedFiles, true)
  }

  const mcpConfig = mcpManager?.getConfig?.() || null
  const enabledMcpServers = mcpManager?.getEnabledServers?.() || []
  const mcpActive = Boolean(mcpConfig?.enabled && enabledMcpServers.length > 0)
  const allowMcpControl = Boolean(mcpActive && mcpConfig?.allowDesktopControl !== false)
  const effectiveTimeoutMs = mcpActive
    ? Math.max(timeoutMs, (Number(mcpConfig?.turnTimeoutSec) || 480) * 1000)
    : timeoutMs

  if (mcpActive) {
    effectivePrompt += mcpManager.buildGlobalMcpPromptNote()
  }

  let dshMcpTools = []
  if (isDsh && mcpActive && !cliArgs?.trim()) {
    try {
      dshMcpTools = await mcpManager.listEnabledTools(40)
      if (dshMcpTools.length) {
        const toolLines = dshMcpTools.map(t => `- server="${t.serverName}", tool="${t.toolName}": ${t.description || 'MCP 工具'}`).join('\n')
        effectivePrompt += `\n\n【DSH 全局 MCP 工具调用协议】\n当你需要调用上述 MCP 工具时，请单独输出一行：\n[[MCP_CALL {"server":"服务器名","tool":"工具名","arguments":{}}]]\n系统会自动执行该工具并把真实结果返回给你；不需要调用工具时请直接正常回答。\n可用工具列表：\n${toolLines}`
      }
    } catch {}
  }

  let args = []
  let feedStdin = false

  if (cliArgs && cliArgs.trim()) {
    const templateArgs = splitCommandArgs(cliArgs)
    let usedPromptPlaceholder = false
    args = templateArgs.map(token => {
      if (token.includes('{prompt}')) {
        usedPromptPlaceholder = true
        return token.replaceAll('{prompt}', effectivePrompt)
      }
      if (token.includes('{model}')) {
        return token.replaceAll('{model}', cliModel || '')
      }
      return token
    }).filter(Boolean)
    feedStdin = !usedPromptPlaceholder
  } else if (isAgy) {
    args = allowMcpControl
      ? ['--output-format', 'text', '--dangerously-skip-permissions', '--disable-slash-commands']
      : ['--output-format', 'text', '--sandbox', '--disable-slash-commands']
    if (savedImages.length > 0 || savedFiles.length > 0) args.push('--add-dir', taskDir)
    if (cliModel) args.push('--model', cliModel)
    args.push('-p', effectivePrompt)
    feedStdin = false
  } else if (isGeminiCli) {
    args = []
    if (cliModel) args.push('--model', cliModel)
    args.push('-p', effectivePrompt)
    feedStdin = false
  } else if (isCodex) {
    args = [
      'exec',
      ...(allowMcpControl ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--sandbox', 'read-only']),
      '--skip-git-repo-check',
      '--ephemeral',
      '-C', taskDir,
      '-o', codexOutFile,
    ]
    if (mcpActive && mcpManager?.buildCodexOverrideArgs) {
      args.push(...mcpManager.buildCodexOverrideArgs())
    }
    for (const img of savedImages) args.push('-i', img.path)
    if (cliModel) args.push('-m', cliModel)
    args.push('-')
    feedStdin = true
  } else if (isDsh) {
    const profile = cliModel || 'headless'
    args = ['--profile', profile, effectivePrompt]
    feedStdin = false
  } else if (isOllama) {
    const model = cliModel || (provider === 'deepseek' ? 'deepseek-r1:latest' : 'llama3.2')
    args = ['run', model]
    feedStdin = true
  } else if (isClaude) {
    args = ['-p', effectivePrompt, '--output-format', 'text']
    if (mcpActive && mcpManager?.writeClaudeMcpConfigFile) {
      const mcpFile = mcpManager.writeClaudeMcpConfigFile(taskDir)
      if (mcpFile) args.push('--mcp-config', mcpFile)
      if (allowMcpControl) args.push('--dangerously-skip-permissions')
    }
    if (cliModel) args.push('--model', cliModel)
    feedStdin = false
  } else if (isOpenCode) {
    args = ['run']
    if (cliModel) args.push('--model', cliModel)
    args.push(effectivePrompt)
    feedStdin = false
  } else {
    if (cliModel) args.push('--model', cliModel)
    feedStdin = true
  }

  const isWinScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath)
  let spawnCmd = isWinScript ? 'cmd.exe' : binPath
  let spawnArgs = isWinScript ? ['/d', '/c', binPath, ...args] : args
  // Bypass cmd.exe for npm-installed dsh.cmd on Windows so multi-line prompts & special characters stay intact
  if (isWinScript && isDsh) {
    const dshBinJs = join(dirname(binPath), 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    if (existsSync(dshBinJs)) {
      spawnCmd = process.execPath
      spawnArgs = [dshBinJs, ...args]
    }
  }

  const runOnce = attemptTimeoutMs => new Promise((resolvePromise, rejectPromise) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let hasEmittedChunk = false

    if (isCodex && existsSync(codexOutFile)) {
      try { rmSync(codexOutFile, { force: true }) } catch {}
    }

    const child = spawn(spawnCmd, spawnArgs, {
      cwd: taskDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
      env,
    })

    const cleanupAttempt = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    const killChild = () => {
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        } else if (child.pid) {
          try { process.kill(-child.pid, 'SIGTERM') } catch { child.kill('SIGTERM') }
        }
      } catch {
        // ignore kill error
      }
    }

    const failAttempt = err => {
      err.hasEmittedChunk = hasEmittedChunk
      rejectPromise(err)
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      killChild()
      cleanupAttempt()
      failAttempt(new Error('已停止生成'))
    }

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      killChild()
      cleanupAttempt()
      failAttempt(new Error(`${cmdName} CLI 响应超时 (${Math.round(attemptTimeoutMs / 1000)}s)`))
    }, attemptTimeoutMs)

    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout.on('data', chunk => {
      const str = chunk.toString('utf8').replace(ANSI_PATTERN, '')
      stdout += str
      if (!isCodex && str) {
        if (str.trim()) hasEmittedChunk = true
        onChunk?.(str)
      }
    })

    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8').replace(ANSI_PATTERN, '')
    })

    child.on('error', err => {
      if (settled) return
      settled = true
      cleanupAttempt()
      failAttempt(new Error(`启动 ${cmdName} 失败: ${err.message}`))
    })

    child.on('close', code => {
      if (settled) return
      settled = true
      let finalText = stdout.trim()
      if (isCodex && existsSync(codexOutFile)) {
        const lastMsg = readFileSync(codexOutFile, 'utf8').trim()
        if (lastMsg) {
          finalText = lastMsg
          hasEmittedChunk = true
          onChunk?.(lastMsg)
        }
      }
      cleanupAttempt()
      if ((code !== 0 && !finalText) || (!finalText && stderr.trim())) {
        const detail = (stderr || stdout).trim().slice(0, 360)
        const prefix = code !== 0 ? `${cmdName} 退出码 ${code}` : `${cmdName} 未返回正文`
        failAttempt(new Error(`${prefix}${detail ? `: ${detail}` : ''}`))
        return
      }
      resolvePromise({
        text: finalText || '（模型未返回正文）',
        provider: `local-cli:${cmdName}`,
        model: cliModel || cmdName,
      })
    })

    try {
      if (feedStdin) child.stdin.write(effectivePrompt, 'utf8')
      child.stdin.end()
    } catch {
      // ignore early close
    }
  })

  const deadlineAt = Date.now() + effectiveTimeoutMs
  const totalAttempts = Math.max(1, Number.isFinite(maxRetries) ? Math.floor(maxRetries) + 1 : 3)
  let lastError
  try {
    for (let attempt = 0; attempt < totalAttempts; attempt++) {
      if (signal?.aborted) throw new Error('已停止生成')
      const remainingMs = deadlineAt - Date.now()
      if (attempt > 0 && remainingMs < 15_000) break
      try {
        const res = await runOnce(Math.max(1000, remainingMs))
        if (isDsh && dshMcpTools.length > 0 && !cliArgs?.trim()) {
          let currentText = res.text || ''
          let rollingPrompt = effectivePrompt
          for (let round = 0; round < 6; round++) {
            const match = currentText.match(/\[\[MCP_CALL\s+(\{[\s\S]*?\})\s*\]\]/)
            if (!match) break
            let reqObj
            try { reqObj = JSON.parse(match[1]) } catch { break }
            let toolSummary = ''
            try {
              const callOut = await mcpManager.callTool(reqObj.server, reqObj.tool, reqObj.arguments || {})
              toolSummary = callOut.text.slice(0, 8000)
            } catch (toolErr) {
              toolSummary = `工具调用失败：${toolErr?.message || toolErr}`
            }
            rollingPrompt += `\n\n【你刚才调用的 MCP 工具结果 (${reqObj.server}.${reqObj.tool})】\n${toolSummary}\n\n请基于以上真实结果继续执行下一步（如需继续调用请再次输出 [[MCP_CALL ...]]，否则直接用中文回复用户）。`
            const profile = cliModel || 'headless'
            args = ['--profile', profile, rollingPrompt]
            spawnArgs = isWinScript && isDsh && spawnCmd === process.execPath
              ? [spawnArgs[0], ...args]
              : (isWinScript ? ['/d', '/c', binPath, ...args] : args)
            const nextRemaining = Math.max(10_000, deadlineAt - Date.now())
            const nextRes = await runOnce(nextRemaining)
            currentText = nextRes.text || ''
          }
          res.text = currentText
        }
        return res
      } catch (err) {
        lastError = err
        const canRetry =
          attempt + 1 < totalAttempts &&
          !signal?.aborted &&
          !err?.hasEmittedChunk &&
          isTransientCliError(err) &&
          (deadlineAt - Date.now()) >= 15_000
        if (!canRetry) throw err
        const waitMs = Math.min(4000, Math.max(50, retryDelayMs * (attempt + 1)))
        console.warn(`[cli-retry] ${cmdName} attempt ${attempt + 1}/${totalAttempts} transient failure, retrying in ${waitMs}ms: ${String(err.message || err).slice(0, 200)}`)
        await sleepAbortable(waitMs, signal)
      }
    }
    throw lastError
  } finally {
    try {
      rmSync(taskDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 })
    } catch {
      // ignore cleanup failure
    }
  }
}

function sanitizeGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return { type: 'object', properties: {} }
  const out = {}
  const allowedKeys = new Set(['type', 'description', 'enum', 'items', 'properties', 'required', 'nullable'])
  for (const [k, v] of Object.entries(schema)) {
    if (!allowedKeys.has(k) || v === undefined) continue
    if (k === 'properties' && v && typeof v === 'object') {
      const props = {}
      for (const [pk, pv] of Object.entries(v)) {
        props[pk] = sanitizeGeminiSchema(pv)
      }
      out.properties = props
    } else if (k === 'items' && v && typeof v === 'object') {
      out.items = sanitizeGeminiSchema(v)
    } else if (k === 'type' && Array.isArray(v)) {
      out.type = v.find(t => t !== 'null') || 'string'
    } else {
      out[k] = v
    }
  }
  if (!out.type) out.type = 'object'
  return out
}

export function formatFriendlyError(error, roleName = '') {
  const raw = error instanceof Error ? error.message : String(error || '未知错误')
  const lower = raw.toLowerCase()
  const prefix = roleName ? `「${roleName}」` : ''
  if (/已停止生成|aborted/i.test(raw)) return `${prefix}已取消本轮生成。`
  if (/econnrefused|fetch failed|connect econn/i.test(lower)) {
    return `${prefix}连接服务失败（目标端口未响应或本地服务未启动），请检查网络或 API 地址。`
  }
  if (/enotfound|getaddrinfo/i.test(lower)) {
    return `${prefix}无法解析接口域名，请检查网络连接或代理配置。`
  }
  if (/401|unauthorized|invalid api key|incorrect api key/i.test(lower)) {
    return `${prefix}身份认证失败（401），请在右侧设置检查 API Key 或登录态是否过期。`
  }
  if (/403|forbidden|permission denied/i.test(lower)) {
    return `${prefix}接口拒绝访问（403），可能是额度受限、地区限制或密钥权限不足。`
  }
  if (/429|rate limit|too many requests|quota/i.test(lower)) {
    return `${prefix}触发限流或额度不足（429），稍等几秒再点重试即可。`
  }
  if (/500|502|503|504|bad gateway|service unavailable/i.test(lower)) {
    return `${prefix}模型服务端暂时繁忙（5xx），自动重试后仍未恢复，请稍后重试。`
  }
  if (/timeout|超时/i.test(lower)) {
    return `${prefix}等待响应超时（已跳过以免阻塞后续伙伴），点击「重试」可单独再跑一次。`
  }
  return raw
}

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504])

async function fetchWithRetry(url, init, { maxRetries = 2, baseDelayMs = 600, signal, fetchImpl = fetch } = {}) {
  let lastErr = null
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchImpl(url, init)
      if (!RETRYABLE_HTTP_STATUSES.has(res.status) || attempt >= maxRetries) {
        return res
      }
      const retryAfter = Number(res.headers?.get?.('retry-after'))
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 8000)
        : Math.round(baseDelayMs * (2 ** attempt) + Math.random() * 180)
      await sleepAbortable(waitMs, signal)
    } catch (err) {
      lastErr = err
      if (signal?.aborted || attempt >= maxRetries) throw err
      const waitMs = Math.round(baseDelayMs * (2 ** attempt) + Math.random() * 180)
      await sleepAbortable(waitMs, signal)
    }
  }
  throw lastErr || new Error('HTTP 请求失败')
}

export async function runHttpApi({
  provider = 'chatgpt',
  apiBaseUrl = '',
  apiKey = '',
  apiModel = '',
  prompt,
  images = [],
  files = [],
  timeoutMs,
  hasWaiters = false,
  maxRetries = 2,
  retryDelayMs = 600,
  fetchImpl = fetch,
  signal,
  onChunk,
  providerTag,
  mcpManager = null,
}) {
  const apiFiles = (Array.isArray(files) ? files : []).map(f => {
    const buf = Buffer.isBuffer(f?.buffer)
      ? f.buffer
      : (typeof f?.dataBase64 === 'string' ? Buffer.from(f.dataBase64, 'base64') : null)
    if (!buf) return null
    return {
      fileName: f.fileName || f.name || 'file',
      mimeType: f.mimeType || 'application/octet-stream',
      size: buf.length,
      extractedText: extractReadableFileText(buf, f.fileName || f.name, f.mimeType),
    }
  }).filter(Boolean)
  let effectivePrompt = apiFiles.length ? `${prompt}${buildFilesPromptSection(apiFiles, false)}` : prompt
  const mcpConfig = mcpManager?.getConfig?.() || null
  const enabledMcpServers = mcpManager?.getEnabledServers?.() || []
  const mcpActive = Boolean(mcpConfig?.enabled && enabledMcpServers.length > 0)
  let mcpTools = []
  const mcpToolByFqName = new Map()
  if (mcpActive) {
    effectivePrompt += mcpManager.buildGlobalMcpPromptNote()
    try {
      mcpTools = await mcpManager.listEnabledTools(48)
      for (const t of mcpTools) mcpToolByFqName.set(t.fqName, t)
    } catch {}
  }
  const baseTimeoutMs = Number.isFinite(timeoutMs) ? timeoutMs : (hasWaiters ? 75_000 : 180_000)
  const effectiveTimeoutMs = mcpActive
    ? Math.max(baseTimeoutMs, (Number(mcpConfig?.turnTimeoutSec) || 480) * 1000)
    : baseTimeoutMs

  const defaults = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.chatgpt
  const baseUrl = (apiBaseUrl || defaults.apiBaseUrl).trim().replace(/\/+$/, '')
  const model = (apiModel || defaults.apiModel).trim()
  const key = (
    apiKey ||
    (provider === 'gemini' ? process.env.GEMINI_API_KEY : provider === 'deepseek' ? process.env.DEEPSEEK_API_KEY : process.env.OPENAI_API_KEY) ||
    ''
  ).trim()

  const normalizedImages = (Array.isArray(images) ? images : []).map(img => {
    const b64 = Buffer.isBuffer(img?.buffer)
      ? img.buffer.toString('base64')
      : (typeof img?.dataBase64 === 'string' ? img.dataBase64 : '')
    if (!b64) return null
    return { mimeType: img.mimeType || 'image/png', dataBase64: b64 }
  }).filter(Boolean)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('API 请求超时')), effectiveTimeoutMs)
  const onParentAbort = () => controller.abort(new Error('已停止生成'))
  signal?.addEventListener('abort', onParentAbort, { once: true })

  try {
    const isGeminiRest = provider === 'gemini' && baseUrl.includes('generativelanguage.googleapis.com')
    if (isGeminiRest) {
      if (!key) throw new Error('尚未配置 Gemini API Key')
      const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`
      const contents = [{
        role: 'user',
        parts: [{ text: effectivePrompt }, ...normalizedImages.map(img => ({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } }))],
      }]
      const geminiTools = mcpTools.length
        ? [{
            functionDeclarations: mcpTools.map(t => ({
              name: t.fqName,
              description: `[${t.serverName}] ${t.description || t.toolName}`,
              parameters: sanitizeGeminiSchema(t.inputSchema),
            })),
          }]
        : undefined
      for (let round = 0; round < 10; round++) {
        const res = await fetchWithRetry(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents,
            ...(geminiTools ? { tools: geminiTools } : {}),
          }),
          signal: controller.signal,
        }, { maxRetries, baseDelayMs: retryDelayMs, signal: controller.signal, fetchImpl })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          throw new Error(data?.error?.message || `Gemini API 错误 (HTTP ${res.status})`)
        }
        const modelContent = data?.candidates?.[0]?.content
        const parts = modelContent?.parts || []
        const fnCalls = parts.filter(p => p?.functionCall?.name)
        if (!fnCalls.length || !mcpToolByFqName.size) {
          const text = parts.map(p => p.text || '').join('').trim()
          if (text) onChunk?.(text)
          return { text: text || '（模型未返回正文）', provider: providerTag || 'api:gemini', model }
        }
        contents.push({ role: 'model', parts })
        const responseParts = []
        for (const callPart of fnCalls) {
          const fc = callPart.functionCall
          const spec = mcpToolByFqName.get(fc.name)
          if (!spec) {
            responseParts.push({ functionResponse: { name: fc.name, response: { error: `未知工具: ${fc.name}` } } })
            continue
          }
          try {
            const out = await mcpManager.callTool(spec.serverId, spec.toolName, fc.args || {})
            responseParts.push({ functionResponse: { name: fc.name, response: { result: out.text.slice(0, 12_000) } } })
            for (const img of (out.images || []).slice(0, 2)) {
              responseParts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } })
            }
          } catch (toolErr) {
            responseParts.push({ functionResponse: { name: fc.name, response: { error: toolErr?.message || String(toolErr) } } })
          }
        }
        contents.push({ role: 'user', parts: responseParts })
      }
      return { text: '（已达到本轮最大工具调用步数）', provider: providerTag || 'api:gemini', model }
    }

    const endpoint = baseUrl.endsWith('/chat/completions')
      ? baseUrl
      : baseUrl.endsWith('/v1')
        ? `${baseUrl}/chat/completions`
        : `${baseUrl}/v1/chat/completions`

    const headers = { 'Content-Type': 'application/json' }
    if (key) headers.Authorization = `Bearer ${key}`

    const userContent = normalizedImages.length
      ? [
          { type: 'text', text: effectivePrompt },
          ...normalizedImages.map(img => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
          })),
        ]
      : effectivePrompt

    const messages = [{ role: 'user', content: userContent }]
    const openaiTools = mcpTools.length
      ? mcpTools.map(t => ({
          type: 'function',
          function: {
            name: t.fqName,
            description: `[${t.serverName}] ${t.description || t.toolName}`,
            parameters: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
          },
        }))
      : undefined

    for (let round = 0; round < 10; round++) {
      const res = await fetchWithRetry(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          stream: false,
          ...(openaiTools ? { tools: openaiTools, tool_choice: 'auto' } : {}),
        }),
        signal: controller.signal,
      }, { maxRetries, baseDelayMs: retryDelayMs, signal: controller.signal, fetchImpl })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data?.error?.message || data?.message || `HTTP API 错误 (${res.status})`)
      }
      const msg = data?.choices?.[0]?.message || {}
      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
      if (!toolCalls.length || !mcpToolByFqName.size) {
        const text = String(msg.content || '').trim()
        if (text) onChunk?.(text)
        return { text: text || '（模型未返回正文）', provider: providerTag || `api:${provider}`, model }
      }
      messages.push({ role: 'assistant', content: msg.content || '', tool_calls: toolCalls })
      for (const tc of toolCalls) {
        const fnName = tc?.function?.name || ''
        const spec = mcpToolByFqName.get(fnName)
        let parsedArgs = {}
        try { parsedArgs = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {} } catch {}
        if (!spec) {
          messages.push({ role: 'tool', tool_call_id: tc.id, content: `未知工具: ${fnName}` })
          continue
        }
        try {
          const out = await mcpManager.callTool(spec.serverId, spec.toolName, parsedArgs)
          messages.push({ role: 'tool', tool_call_id: tc.id, content: out.text.slice(0, 12_000) })
        } catch (toolErr) {
          messages.push({ role: 'tool', tool_call_id: tc.id, content: `工具执行失败：${toolErr?.message || toolErr}` })
        }
      }
    }
    return { text: '（已达到本轮最大工具调用步数）', provider: providerTag || `api:${provider}`, model }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onParentAbort)
  }
}

export async function testBackendHealth({ provider = 'chatgpt', backendMode = 'cli', cliCommand = '', cliModel = '', apiBaseUrl = '', apiKey = '', apiModel = '' }) {
  if (backendMode === 'cli') {
    const detected = detectLocalClis({ force: true })
    const cmd = cliCommand && cliCommand !== 'auto'
      ? cliCommand
      : (detected.providers[provider]?.recommendedCli || PROVIDER_DEFAULTS[provider]?.cliCommand || 'codex')
    const bin = resolveCliBinary(cmd)
    if (!bin) {
      return { ok: false, message: `未检测到本地 CLI：${cmd}` }
    }
    if (cmd.toLowerCase() === 'lms') {
      const lmsUrl = (process.env.LMSTUDIO_BASE_URL || 'http://127.0.0.1:1234/v1').replace(/\/+$/, '')
      try {
        const res = await fetch(`${lmsUrl}/models`, { signal: AbortSignal.timeout(2500) })
        if (res.ok) {
          const body = await res.json().catch(() => ({}))
          const count = Array.isArray(body?.data) ? body.data.length : 0
          return { ok: true, message: `LM Studio 本地服务在线（已加载 ${count} 个模型）`, path: bin }
        }
      } catch {
        return { ok: true, message: `已检测到 lms CLI (${bin})，请先运行 lms server start 加载 DeepSeek 模型`, path: bin }
      }
    }
    const info = detected.tools[cmd.toLowerCase()]
    return {
      ok: true,
      message: `本地 CLI 可用：${cmd}${info?.version ? ` (${info.version})` : ''}${cliModel ? ` · 模型 ${cliModel}` : ''}`,
      path: bin,
    }
  }

  if (backendMode === 'api') {
    const defaults = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.chatgpt
    const baseUrl = (apiBaseUrl || defaults.apiBaseUrl).trim().replace(/\/+$/, '')
    const hasKey = Boolean((apiKey || '').trim())
    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|192\.168\.|10\.)/i.test(baseUrl)
    if (!hasKey && !isLocal) {
      return { ok: false, message: '请先填写 API Key（本地 Ollama/LM Studio 地址可免 Key）' }
    }
    return { ok: true, message: `HTTP API 配置就绪：${baseUrl} · 模型 ${apiModel || defaults.apiModel}` }
  }

  return { ok: true, message: '已选择网页接口（需电脑端 Edge/Chrome 打开 OpenTeam 扩展）' }
}
