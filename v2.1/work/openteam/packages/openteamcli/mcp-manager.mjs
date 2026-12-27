import { execFile, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const DEFAULT_TURN_TIMEOUT_SEC = 480
const MCP_CLIENT_INFO = { name: 'xingyu-global-mcp', version: '2.6.0' }
const INTERNAL_CODEX_MCP_NAMES = new Set(['node_repl'])

function sanitizeServerName(raw = '') {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return clean.slice(0, 64) || `mcp-${randomUUID().slice(0, 6)}`
}

function normalizeStringArray(input) {
  if (Array.isArray(input)) return input.map(v => String(v ?? '')).filter(Boolean)
  if (typeof input === 'string' && input.trim()) {
    const out = []
    let cur = ''
    let quote = ''
    for (const ch of input.trim()) {
      if (quote) {
        if (ch === quote) quote = ''
        else cur += ch
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (/\s/.test(ch)) {
        if (cur) { out.push(cur); cur = '' }
      } else {
        cur += ch
      }
    }
    if (cur) out.push(cur)
    return out
  }
  return []
}

function normalizeStringMap(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    const key = String(k || '').trim()
    if (!key) continue
    out[key] = String(v ?? '')
  }
  return out
}

export function normalizeMcpServer(input = {}) {
  const name = sanitizeServerName(input.name || input.id || '')
  const url = String(input.url || '').trim()
  const command = String(input.command || '').trim()
  const transport = input.transport === 'http' || (!command && /^https?:\/\//i.test(url)) ? 'http' : 'stdio'
  return {
    id: sanitizeServerName(input.id || name),
    name,
    transport,
    command: transport === 'stdio' ? command : '',
    args: transport === 'stdio' ? normalizeStringArray(input.args) : [],
    cwd: transport === 'stdio' ? String(input.cwd || '').trim() : '',
    url: transport === 'http' ? url : '',
    env: normalizeStringMap(input.env),
    headers: normalizeStringMap(input.headers),
    enabled: input.enabled !== false,
    description: String(input.description || '').trim(),
    source: String(input.source || 'user').trim(),
    updatedAt: Number(input.updatedAt) || Date.now(),
  }
}

function findCuaDriverBinary() {
  const envBin = process.env.XINGYU_CUA_DRIVER_BIN
  if (envBin && existsSync(envBin)) return envBin
  if (process.platform === 'win32') {
    const candidates = [
      join(process.env.LOCALAPPDATA || '', 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe'),
      join(homedir(), 'AppData', 'Local', 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe'),
      join(homedir(), '.local', 'bin', 'cua-driver.exe'),
    ]
    for (const c of candidates) {
      if (c && existsSync(c)) return c
    }
  } else {
    const candidates = [
      '/usr/local/bin/cua-driver',
      '/opt/homebrew/bin/cua-driver',
      join(homedir(), '.local', 'bin', 'cua-driver'),
    ]
    for (const c of candidates) {
      if (existsSync(c)) return c
    }
  }
  return null
}

function parseTomlStringValue(raw) {
  const s = String(raw || '').trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.startsWith("'")) return s.slice(1, -1)
    try { return JSON.parse(s) } catch { return s.slice(1, -1) }
  }
  return s
}

function parseTomlStringArray(raw) {
  const s = String(raw || '').trim()
  if (!s.startsWith('[') || !s.endsWith(']')) return []
  try {
    const parsed = JSON.parse(s)
    if (Array.isArray(parsed)) return parsed.map(String)
  } catch {}
  const items = []
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'/g
  let m
  while ((m = re.exec(s)) !== null) {
    if (m[1] !== undefined) {
      try { items.push(JSON.parse(`"${m[1]}"`)) } catch { items.push(m[1]) }
    } else if (m[2] !== undefined) {
      items.push(m[2])
    }
  }
  return items
}

export function parseCodexMcpToml(tomlText = '') {
  const servers = new Map()
  let section = null
  let sectionSub = null
  for (const rawLine of String(tomlText || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const headerMatch = line.match(/^\[([^\]]+)\]$/)
    if (headerMatch) {
      const path = headerMatch[1].trim()
      const m = path.match(/^mcp_servers\.([A-Za-z0-9_-]+)(?:\.(env|headers))?$/)
      if (m && !INTERNAL_CODEX_MCP_NAMES.has(m[1])) {
        section = m[1]
        sectionSub = m[2] || null
        if (!servers.has(section)) {
          servers.set(section, {
            id: section,
            name: section,
            transport: 'stdio',
            command: '',
            args: [],
            cwd: '',
            url: '',
            env: {},
            headers: {},
            enabled: false,
            source: 'codex-config',
            description: `从本机 Codex 配置发现的 MCP (${section})`,
          })
        }
      } else {
        section = null
        sectionSub = null
      }
      continue
    }
    if (!section) continue
    const eqIdx = line.indexOf('=')
    if (eqIdx <= 0) continue
    const key = line.slice(0, eqIdx).trim()
    const valRaw = line.slice(eqIdx + 1).trim()
    const entry = servers.get(section)
    if (sectionSub === 'env') {
      entry.env[key] = parseTomlStringValue(valRaw)
    } else if (sectionSub === 'headers') {
      entry.headers[key] = parseTomlStringValue(valRaw)
    } else if (key === 'command') {
      entry.command = parseTomlStringValue(valRaw)
      entry.transport = 'stdio'
    } else if (key === 'args') {
      entry.args = parseTomlStringArray(valRaw)
    } else if (key === 'cwd') {
      entry.cwd = parseTomlStringValue(valRaw)
    } else if (key === 'url') {
      entry.url = parseTomlStringValue(valRaw)
      entry.transport = 'http'
    }
  }
  return [...servers.values()]
    .filter(s => (s.transport === 'http' ? Boolean(s.url) : Boolean(s.command)))
    .map(normalizeMcpServer)
}

export async function discoverHostMcpServers() {
  const discovered = []
  const seen = new Set()
  const add = (server) => {
    const norm = normalizeMcpServer(server)
    if (!norm.name || seen.has(norm.name.toLowerCase())) return
    seen.add(norm.name.toLowerCase())
    discovered.push(norm)
  }

  // 1. Native desktop/game automation MCP: cua-driver (enabled by default when installed!)
  const cuaBin = findCuaDriverBinary()
  if (cuaBin) {
    add({
      id: 'cua-driver',
      name: 'cua-driver',
      transport: 'stdio',
      command: cuaBin,
      args: ['mcp'],
      enabled: true,
      source: 'host-detected',
      description: 'Windows 桌面与游戏操控 MCP（截屏、识别窗口、点击、拖拽、按键——可让 Gemini / GPT / DeepSeek 看屏并操控云顶之弈或任意桌面软件）',
    })
  }

  // 2. Discover MCP servers already registered in agy CLI
  try {
    const { stdout } = await execFileAsync('agy', ['mcp', 'list'], { timeout: 6000, windowsHide: true })
    for (const rawLine of String(stdout || '').split(/\r?\n/).slice(1)) {
      const line = rawLine.trim()
      if (!line) continue
      const m = line.match(/^(\S+)\s+(stdio|http)\s+(enabled|disabled)\s+(.+)$/i)
      if (!m) continue
      const [, name, type, status, cmdOrUrl] = m
      if (type.toLowerCase() === 'http') {
        add({
          id: name,
          name,
          transport: 'http',
          url: cmdOrUrl.trim(),
          enabled: status.toLowerCase() === 'enabled',
          source: 'agy-mcp',
          description: `从本机 agy CLI 发现的 MCP (${name})`,
        })
      } else {
        const parts = normalizeStringArray(cmdOrUrl)
        if (parts.length) {
          add({
            id: name,
            name,
            transport: 'stdio',
            command: parts[0],
            args: parts.slice(1),
            enabled: status.toLowerCase() === 'enabled',
            source: 'agy-mcp',
            description: `从本机 agy CLI 发现的 MCP (${name})`,
          })
        }
      }
    }
  } catch {}

  // 3. Discover MCP servers in ~/.codex/config.toml (e.g., bilibili, xiaohongshu)
  const codexTomlPath = join(homedir(), '.codex', 'config.toml')
  if (existsSync(codexTomlPath)) {
    try {
      const raw = readFileSync(codexTomlPath, 'utf8')
      for (const s of parseCodexMcpToml(raw)) {
        add(s)
      }
    } catch {}
  }

  return discovered
}

export function parseMcpServersJson(rawInput) {
  const parsed = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput
  const mapObj = parsed?.mcpServers && typeof parsed.mcpServers === 'object'
    ? parsed.mcpServers
    : (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null)
  if (!mapObj) throw new Error('JSON 格式应包含 mcpServers 对象，例如 {"mcpServers":{"demo":{"command":"npx","args":[...]}}}')
  const out = []
  for (const [name, def] of Object.entries(mapObj)) {
    if (!def || typeof def !== 'object') continue
    const url = String(def.url || def.serverUrl || '').trim()
    const command = String(def.command || '').trim()
    if (!url && !command) continue
    out.push(normalizeMcpServer({
      id: name,
      name,
      transport: url && !command ? 'http' : 'stdio',
      command,
      args: def.args || [],
      cwd: def.cwd || '',
      url,
      env: def.env || {},
      headers: def.headers || {},
      enabled: def.disabled === true ? false : (def.enabled !== false),
      description: def.description || '',
      source: 'json-import',
    }))
  }
  if (!out.length) throw new Error('未在 JSON 中找到有效的 MCP 服务器配置')
  return out
}

// ============================================================
// Lightweight Zero-Dependency MCP Client (stdio & Streamable HTTP)
// ============================================================

class StdioMcpConnection {
  constructor(server) {
    this.server = server
    this.child = null
    this.nextId = 1
    this.pending = new Map()
    this.buffer = Buffer.alloc(0)
    this.initialized = false
    this.toolsCache = null
    this.lastUsedAt = Date.now()
    this.stderrTail = ''
  }

  async ensureReady(timeoutMs = 20_000) {
    this.lastUsedAt = Date.now()
    if (this.initialized && this.child && !this.child.killed && this.child.exitCode === null) return
    await this.close()
    const env = { ...process.env, ...this.server.env }
    const isWinScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(this.server.command)
    const spawnCmd = isWinScript ? 'cmd.exe' : this.server.command
    const spawnArgs = isWinScript ? ['/d', '/c', this.server.command, ...this.server.args] : this.server.args
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: this.server.cwd || undefined,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    this.buffer = Buffer.alloc(0)
    this.stderrTail = ''

    child.stdout.on('data', chunk => this.onData(chunk))
    child.stderr.on('data', chunk => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-1200)
    })
    child.once('exit', code => {
      this.initialized = false
      const err = new Error(`MCP "${this.server.name}" 进程已退出 (code=${code})${this.stderrTail ? `: ${this.stderrTail.trim().slice(-240)}` : ''}`)
      for (const [, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(err)
      }
      this.pending.clear()
    })
    child.once('error', err => {
      this.initialized = false
      for (const [, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(err)
      }
      this.pending.clear()
    })

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: MCP_CLIENT_INFO,
    }, timeoutMs)
    this.notify('notifications/initialized', {})
    this.initialized = true
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
    while (this.buffer.length > 0) {
      // Support both LSP Content-Length framing and newline-delimited JSON-RPC
      const headPreview = this.buffer.subarray(0, Math.min(32, this.buffer.length)).toString('utf8')
      if (/^Content-Length:\s*\d+/i.test(headPreview)) {
        const sep = this.buffer.indexOf('\r\n\r\n')
        if (sep < 0) return
        const headerText = this.buffer.subarray(0, sep).toString('utf8')
        const lenMatch = headerText.match(/Content-Length:\s*(\d+)/i)
        if (!lenMatch) {
          this.buffer = this.buffer.subarray(sep + 4)
          continue
        }
        const contentLen = Number(lenMatch[1])
        const totalNeed = sep + 4 + contentLen
        if (this.buffer.length < totalNeed) return
        const bodyText = this.buffer.subarray(sep + 4, totalNeed).toString('utf8')
        this.buffer = this.buffer.subarray(totalNeed)
        this.handleMessage(bodyText)
        continue
      }
      const nlIdx = this.buffer.indexOf(0x0a)
      if (nlIdx < 0) return
      const line = this.buffer.subarray(0, nlIdx).toString('utf8').trim()
      this.buffer = this.buffer.subarray(nlIdx + 1)
      if (!line) continue
      this.handleMessage(line)
    }
  }

  handleMessage(raw) {
    let msg
    try { msg = JSON.parse(raw) } catch { return }
    if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      } else {
        entry.resolve(msg.result)
      }
    }
  }

  notify(method, params) {
    if (!this.child?.stdin?.writable) return
    const payload = JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })
    this.child.stdin.write(payload + '\n')
  }

  request(method, params, timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin?.writable) return reject(new Error(`MCP "${this.server.name}" 未连接`))
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP "${this.server.name}" 调用 ${method} 超时`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })
      this.child.stdin.write(payload + '\n')
    })
  }

  async listTools(force = false, timeoutMs = 20_000) {
    await this.ensureReady(timeoutMs)
    if (!force && Array.isArray(this.toolsCache)) return this.toolsCache
    const res = await this.request('tools/list', {}, timeoutMs)
    this.toolsCache = Array.isArray(res?.tools) ? res.tools : []
    return this.toolsCache
  }

  async callTool(name, args = {}, timeoutMs = 60_000) {
    await this.ensureReady(20_000)
    this.lastUsedAt = Date.now()
    return await this.request('tools/call', { name, arguments: args || {} }, timeoutMs)
  }

  async close() {
    this.initialized = false
    this.toolsCache = null
    const c = this.child
    this.child = null
    if (c && !c.killed) {
      try { c.kill() } catch {}
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error('MCP connection closed'))
    }
    this.pending.clear()
  }
}

class HttpMcpConnection {
  constructor(server) {
    this.server = server
    this.sessionId = ''
    this.nextId = 1
    this.initialized = false
    this.toolsCache = null
    this.lastUsedAt = Date.now()
  }

  async rpc(method, params, { isNotification = false, timeoutMs = 25_000 } = {}) {
    this.lastUsedAt = Date.now()
    const body = isNotification
      ? { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }
      : { jsonrpc: '2.0', id: this.nextId++, method, ...(params !== undefined ? { params } : {}) }
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...this.server.headers,
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
    }
    const res = await fetch(this.server.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const sid = res.headers.get('mcp-session-id')
    if (sid) this.sessionId = sid
    if (isNotification) return null
    const text = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 220)}`)
    const ct = (res.headers.get('content-type') || '').toLowerCase()
    let jsonObj = null
    if (ct.includes('text/event-stream')) {
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue
        const raw = line.slice(5).trim()
        if (!raw || raw === '[DONE]') continue
        try {
          const parsed = JSON.parse(raw)
          if (parsed && (parsed.result !== undefined || parsed.error !== undefined)) {
            jsonObj = parsed
          }
        } catch {}
      }
    } else if (text.trim()) {
      jsonObj = JSON.parse(text)
    }
    if (!jsonObj) throw new Error('HTTP MCP 未返回有效 JSON-RPC 响应')
    if (jsonObj.error) throw new Error(jsonObj.error.message || JSON.stringify(jsonObj.error))
    return jsonObj.result
  }

  async ensureReady(timeoutMs = 20_000) {
    if (this.initialized) return
    await this.rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: MCP_CLIENT_INFO,
    }, { timeoutMs })
    await this.rpc('notifications/initialized', {}, { isNotification: true, timeoutMs: 5000 }).catch(() => {})
    this.initialized = true
  }

  async listTools(force = false, timeoutMs = 20_000) {
    await this.ensureReady(timeoutMs)
    if (!force && Array.isArray(this.toolsCache)) return this.toolsCache
    const res = await this.rpc('tools/list', {}, { timeoutMs })
    this.toolsCache = Array.isArray(res?.tools) ? res.tools : []
    return this.toolsCache
  }

  async callTool(name, args = {}, timeoutMs = 60_000) {
    await this.ensureReady(20_000)
    return await this.rpc('tools/call', { name, arguments: args || {} }, { timeoutMs })
  }

  async close() {
    this.initialized = false
    this.toolsCache = null
    this.sessionId = ''
  }
}

// ============================================================
// Global MCP Manager (persistence, CLI sync, live tool calls)
// ============================================================

let cachedHostElevation = null
export function detectHostElevation() {
  if (cachedHostElevation) return cachedHostElevation
  let isElevated = false
  if (process.platform === 'win32') {
    try {
      execFileSync('net', ['session'], { stdio: 'ignore', windowsHide: true, timeout: 3000 })
      isElevated = true
    } catch {
      isElevated = false
    }
  } else if (typeof process.geteuid === 'function') {
    isElevated = process.geteuid() === 0
  }
  cachedHostElevation = { platform: process.platform, isElevated }
  return cachedHostElevation
}

export function createGlobalMcpManager(options = {}) {
  const configPath = options.configPath || null
  const skipAutoDiscover = Boolean(options.skipAutoDiscover)
  const skipCliSync = Boolean(options.skipCliSync)
  const connections = new Map() // serverId -> StdioMcpConnection | HttpMcpConnection

  let config = loadConfig()
  let lastSyncResult = { agy: { synced: false, detail: '' }, updatedAt: 0 }

  function defaultConfig() {
    const servers = []
    if (!skipAutoDiscover) {
      const cuaBin = findCuaDriverBinary()
      if (cuaBin) {
        servers.push(normalizeMcpServer({
          id: 'cua-driver',
          name: 'cua-driver',
          transport: 'stdio',
          command: cuaBin,
          args: ['mcp'],
          enabled: true,
          source: 'host-detected',
          description: 'Windows 桌面与游戏操控 MCP（截屏、识别窗口、点击、拖拽、按键——可让 Gemini / GPT / DeepSeek 看屏并操控云顶之弈或任意桌面软件）',
        }))
      }
      const codexTomlPath = join(homedir(), '.codex', 'config.toml')
      if (existsSync(codexTomlPath)) {
        try {
          for (const s of parseCodexMcpToml(readFileSync(codexTomlPath, 'utf8'))) {
            if (!servers.some(x => x.name.toLowerCase() === s.name.toLowerCase())) {
              servers.push(s)
            }
          }
        } catch {}
      }
    }
    return {
      version: 1,
      enabled: true,
      allowDesktopControl: true,
      turnTimeoutSec: DEFAULT_TURN_TIMEOUT_SEC,
      servers,
    }
  }

  function loadConfig() {
    if (configPath && existsSync(configPath)) {
      try {
        const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
        if (parsed && typeof parsed === 'object') {
          return {
            version: 1,
            enabled: parsed.enabled !== false,
            allowDesktopControl: parsed.allowDesktopControl !== false,
            turnTimeoutSec: Number.isFinite(Number(parsed.turnTimeoutSec))
              ? Math.max(60, Math.min(1800, Number(parsed.turnTimeoutSec)))
              : DEFAULT_TURN_TIMEOUT_SEC,
            servers: Array.isArray(parsed.servers) ? parsed.servers.map(normalizeMcpServer) : [],
          }
        }
      } catch {}
    }
    const seeded = defaultConfig()
    if (configPath) {
      try {
        mkdirSync(dirname(configPath), { recursive: true })
        writeFileSync(configPath, JSON.stringify(seeded, null, 2), 'utf8')
      } catch {}
    }
    return seeded
  }

  function persist() {
    if (!configPath) return
    try {
      mkdirSync(dirname(configPath), { recursive: true })
      writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8')
    } catch (err) {
      console.warn(`[global-mcp] persist failed: ${err?.message || err}`)
    }
  }

  function getConfig() {
    return {
      ...config,
      servers: config.servers.map(s => ({ ...s, args: [...s.args], env: { ...s.env }, headers: { ...s.headers } })),
    }
  }

  function getEnabledServers() {
    if (!config.enabled) return []
    return config.servers.filter(s => s.enabled && (s.transport === 'http' ? Boolean(s.url) : Boolean(s.command)))
  }

  function getConnection(server) {
    const existing = connections.get(server.id)
    if (existing) {
      const sameSpec = JSON.stringify(existing.server) === JSON.stringify(server)
      if (sameSpec) return existing
      void existing.close()
      connections.delete(server.id)
    }
    const conn = server.transport === 'http' ? new HttpMcpConnection(server) : new StdioMcpConnection(server)
    connections.set(server.id, conn)
    return conn
  }

  async function syncToAgyCli() {
    if (skipCliSync) return { synced: false, detail: 'skipped' }
    const results = []
    for (const s of config.servers) {
      try {
        if (config.enabled && s.enabled) {
          const addArgs = ['mcp', 'add']
          if (s.transport === 'http') {
            addArgs.push('--type', 'http')
            for (const [k, v] of Object.entries(s.headers || {})) {
              addArgs.push('--header', `${k}: ${v}`)
            }
            addArgs.push(s.name, s.url)
          } else {
            addArgs.push('--type', 'stdio')
            for (const [k, v] of Object.entries(s.env || {})) {
              addArgs.push('--env', `${k}=${v}`)
            }
            addArgs.push(s.name, '--', s.command, ...(s.args || []))
          }
          await execFileAsync('agy', addArgs, { timeout: 10_000, windowsHide: true })
          await execFileAsync('agy', ['mcp', 'enable', s.name], { timeout: 6000, windowsHide: true }).catch(() => {})
          results.push(`${s.name}:enabled`)
        } else {
          await execFileAsync('agy', ['mcp', 'disable', s.name], { timeout: 6000, windowsHide: true }).catch(() => {})
          results.push(`${s.name}:disabled`)
        }
      } catch (err) {
        results.push(`${s.name}:warn(${String(err?.message || err).slice(0, 60)})`)
      }
    }
    lastSyncResult = { agy: { synced: true, detail: results.join(', ') }, updatedAt: Date.now() }
    return lastSyncResult.agy
  }

  async function updateSettings(patch = {}) {
    if (typeof patch.enabled === 'boolean') config.enabled = patch.enabled
    if (typeof patch.allowDesktopControl === 'boolean') config.allowDesktopControl = patch.allowDesktopControl
    if (patch.turnTimeoutSec !== undefined && Number.isFinite(Number(patch.turnTimeoutSec))) {
      config.turnTimeoutSec = Math.max(60, Math.min(1800, Math.round(Number(patch.turnTimeoutSec))))
    }
    persist()
    const sync = await syncToAgyCli()
    return { config: getConfig(), sync }
  }

  async function upsertServer(input) {
    const server = normalizeMcpServer(input)
    if (server.transport === 'http' && !/^https?:\/\//i.test(server.url)) {
      throw Object.assign(new Error('HTTP MCP 地址必须以 http:// 或 https:// 开头'), { status: 400 })
    }
    if (server.transport === 'stdio' && !server.command) {
      throw Object.assign(new Error('Stdio MCP 必须填写启动命令（command）'), { status: 400 })
    }
    const idx = config.servers.findIndex(s => s.id === server.id || s.name.toLowerCase() === server.name.toLowerCase())
    if (idx >= 0) {
      config.servers[idx] = { ...config.servers[idx], ...server, id: config.servers[idx].id, updatedAt: Date.now() }
    } else {
      config.servers.push(server)
    }
    const oldConn = connections.get(server.id)
    if (oldConn) {
      await oldConn.close()
      connections.delete(server.id)
    }
    persist()
    const sync = await syncToAgyCli()
    return { server: config.servers.find(s => s.name.toLowerCase() === server.name.toLowerCase()), config: getConfig(), sync }
  }

  async function patchServer(id, patch = {}) {
    const idx = config.servers.findIndex(s => s.id === id || s.name === id)
    if (idx < 0) throw Object.assign(new Error('mcp_server_not_found'), { status: 404 })
    const merged = normalizeMcpServer({ ...config.servers[idx], ...patch, id: config.servers[idx].id, updatedAt: Date.now() })
    config.servers[idx] = merged
    const oldConn = connections.get(merged.id)
    if (oldConn) {
      await oldConn.close()
      connections.delete(merged.id)
    }
    persist()
    const sync = await syncToAgyCli()
    return { server: merged, config: getConfig(), sync }
  }

  async function removeServer(id) {
    const idx = config.servers.findIndex(s => s.id === id || s.name === id)
    if (idx < 0) throw Object.assign(new Error('mcp_server_not_found'), { status: 404 })
    const [removed] = config.servers.splice(idx, 1)
    const oldConn = connections.get(removed.id)
    if (oldConn) {
      await oldConn.close()
      connections.delete(removed.id)
    }
    if (!skipCliSync) {
      await execFileAsync('agy', ['mcp', 'remove', removed.name], { timeout: 6000, windowsHide: true }).catch(() => {})
    }
    persist()
    return { removed, config: getConfig() }
  }

  async function discoverAndMerge() {
    const found = await discoverHostMcpServers()
    let added = 0
    for (const s of found) {
      const exists = config.servers.some(x => x.name.toLowerCase() === s.name.toLowerCase())
      if (!exists) {
        config.servers.push(s)
        added++
      }
    }
    if (added > 0) persist()
    const sync = await syncToAgyCli()
    return { added, discoveredCount: found.length, config: getConfig(), sync }
  }

  async function importJson(rawJson) {
    const parsed = parseMcpServersJson(rawJson)
    let count = 0
    for (const s of parsed) {
      const idx = config.servers.findIndex(x => x.name.toLowerCase() === s.name.toLowerCase())
      if (idx >= 0) config.servers[idx] = { ...config.servers[idx], ...s, id: config.servers[idx].id }
      else config.servers.push(s)
      count++
    }
    persist()
    const sync = await syncToAgyCli()
    return { imported: count, config: getConfig(), sync }
  }

  async function testServer(id) {
    const server = config.servers.find(s => s.id === id || s.name === id)
    if (!server) throw Object.assign(new Error('mcp_server_not_found'), { status: 404 })
    const started = Date.now()
    const conn = getConnection(server)
    try {
      const tools = await conn.listTools(true, 20_000)
      return {
        ok: true,
        serverId: server.id,
        name: server.name,
        toolCount: tools.length,
        tools: tools.slice(0, 30).map(t => ({ name: t.name, description: String(t.description || '').slice(0, 120) })),
        elapsedMs: Date.now() - started,
      }
    } catch (err) {
      return {
        ok: false,
        serverId: server.id,
        name: server.name,
        error: err?.message || String(err),
        elapsedMs: Date.now() - started,
      }
    }
  }

  async function listEnabledTools(maxTotal = 64) {
    const enabled = getEnabledServers()
    if (!enabled.length) return []
    const all = []
    for (const server of enabled) {
      try {
        const conn = getConnection(server)
        const tools = await conn.listTools(false, 18_000)
        for (const t of tools) {
          if (all.length >= maxTotal) break
          const safeServer = server.name.replace(/[^a-zA-Z0-9_]/g, '_')
          const safeTool = String(t.name || '').replace(/[^a-zA-Z0-9_]/g, '_')
          all.push({
            fqName: `mcp__${safeServer}__${safeTool}`.slice(0, 64),
            serverId: server.id,
            serverName: server.name,
            toolName: t.name,
            description: String(t.description || '').slice(0, 260),
            inputSchema: t.inputSchema && typeof t.inputSchema === 'object'
              ? t.inputSchema
              : { type: 'object', properties: {} },
          })
        }
      } catch (err) {
        console.warn(`[global-mcp] listTools failed for ${server.name}: ${err?.message || err}`)
      }
    }
    return all
  }

  async function callTool(serverNameOrId, toolName, args = {}) {
    const server = getEnabledServers().find(
      s => s.id === serverNameOrId || s.name.toLowerCase() === String(serverNameOrId || '').toLowerCase(),
    )
    if (!server) throw new Error(`未启用或未找到全局 MCP 服务器: ${serverNameOrId}`)
    const conn = getConnection(server)
    const result = await conn.callTool(toolName, args, 60_000)
    const content = Array.isArray(result?.content) ? result.content : []
    const textParts = []
    const images = []
    for (const item of content) {
      if (item?.type === 'text' && typeof item.text === 'string') {
        textParts.push(item.text)
      } else if (item?.type === 'image' && typeof item.data === 'string') {
        images.push({
          mimeType: item.mimeType || 'image/png',
          dataBase64: item.data,
        })
      } else if (item) {
        textParts.push(JSON.stringify(item))
      }
    }
    return {
      isError: Boolean(result?.isError),
      text: textParts.join('\n').trim() || (images.length ? `（返回了 ${images.length} 张截图）` : JSON.stringify(result ?? {})),
      images,
      raw: result,
    }
  }

  function buildCodexOverrideArgs() {
    const enabled = getEnabledServers()
    if (!enabled.length) return []
    const out = []
    for (const s of enabled) {
      const key = s.name.replace(/[^a-zA-Z0-9_-]/g, '_')
      if (s.transport === 'http') {
        out.push('-c', `mcp_servers.${key}.url=${JSON.stringify(s.url)}`)
      } else {
        out.push('-c', `mcp_servers.${key}.command=${JSON.stringify(s.command)}`)
        out.push('-c', `mcp_servers.${key}.args=${JSON.stringify(s.args || [])}`)
        if (s.cwd) out.push('-c', `mcp_servers.${key}.cwd=${JSON.stringify(s.cwd)}`)
        for (const [ek, ev] of Object.entries(s.env || {})) {
          out.push('-c', `mcp_servers.${key}.env.${ek}=${JSON.stringify(ev)}`)
        }
      }
    }
    return out
  }

  function writeClaudeMcpConfigFile(taskDir) {
    const enabled = getEnabledServers()
    if (!enabled.length) return null
    const mcpServers = {}
    for (const s of enabled) {
      if (s.transport === 'http') {
        mcpServers[s.name] = { type: 'http', url: s.url, ...(Object.keys(s.headers || {}).length ? { headers: s.headers } : {}) }
      } else {
        mcpServers[s.name] = {
          type: 'stdio',
          command: s.command,
          args: s.args || [],
          ...(Object.keys(s.env || {}).length ? { env: s.env } : {}),
        }
      }
    }
    const filePath = join(taskDir, 'xingyu-mcp-config.json')
    writeFileSync(filePath, JSON.stringify({ mcpServers }, null, 2), 'utf8')
    return filePath
  }

  function ensureBuiltInLiveServer({ url = '', tokenFile = '', scriptPath = '' } = {}) {
    if (!url || !scriptPath || !existsSync(scriptPath)) return false
    const env = { XINGYU_LIVE_URL: url }
    if (tokenFile) env.XINGYU_LIVE_TOKEN_FILE = tokenFile
    const existing = config.servers.find(s => s.id === 'xingyu-live' || s.name === 'xingyu-live')
    if (existing) {
      const same = existing.command === process.execPath
        && JSON.stringify(existing.args || []) === JSON.stringify([scriptPath])
        && existing.env?.XINGYU_LIVE_URL === env.XINGYU_LIVE_URL
        && (existing.env?.XINGYU_LIVE_TOKEN_FILE || '') === (env.XINGYU_LIVE_TOKEN_FILE || '')
      if (same) return false
      existing.command = process.execPath
      existing.args = [scriptPath]
      existing.env = env
      existing.updatedAt = Date.now()
      persist()
      if (!skipCliSync) void syncToAgyCli().catch(() => {})
      return true
    }
    config.servers.push(normalizeMcpServer({
      id: 'xingyu-live',
      name: 'xingyu-live',
      transport: 'stdio',
      command: process.execPath,
      args: [scriptPath],
      env,
      enabled: true,
      description: '星语实时双向通道 MCP（边打游戏实时播报、中途热指挥收件箱、LCU 自然延迟自动接局、云顶实战攻略与赛后自进化复盘记忆库）',
      source: 'builtin',
    }))
    persist()
    if (!skipCliSync) void syncToAgyCli().catch(() => {})
    return true
  }

  function buildGlobalMcpPromptNote() {
    const enabled = getEnabledServers()
    if (!enabled.length) return ''
    const hasCua = enabled.some(s => s.name.toLowerCase().includes('cua'))
    const hasLive = enabled.some(s => s.name.toLowerCase().includes('xingyu-live'))
    const lines = enabled.map(s => `- **${s.name}** (${s.transport})${s.description ? `：${s.description}` : ''}`)
    const extraHint = hasCua
      ? '\n提示：当用户请你查看桌面、操控软件或协助游玩游戏（如云顶之弈）时，可直接调用 `cua-driver` MCP 工具（如 `list_windows`、`get_desktop_state`、`click`、`drag`、`hotkey` 等）观察画面并执行操作；操作后请重新截屏确认结果。如果游戏窗口因管理员权限或反作弊拦截模拟输入导致点击无效，请立即如实告知用户并提供实时读屏决策建议。'
      : ''
    const liveHint = hasLive
      ? '\n【实时边打边聊 + 云顶自动接局 + 赛后自进化复盘协议（xingyu-live）】执行多步桌面/游戏长任务（如云顶之弈）期间，请遵循：\n1. 开打云顶之弈前必须先调用 `xingyu_get_tft_playbook` 读取置顶的「实战自进化经验库（过往踩坑补丁与用户偏好）」+ 教学攻略，绝不重复踩同一个坑；\n2. 在大厅点击「寻找对局」后，**立刻调用 `xingyu_wait_and_accept_match`**，本地轮询 LCU 并在弹窗出现后自然等待约 1.2–2.2 秒再自动接受（严禁瞬间秒接，也严禁慢速截屏漏接）；\n3. 每回合动手操作前调用 `xingyu_check_user_messages` 读取用户在星语里发来的实时新指挥（换阵容/D牌/留利息/给装备），收到后立即照办；\n4. 每回合或关键节点（选秀/海克斯/升人口/追三星/血量变化）调用 `xingyu_post_update` 发送 1–2 句简短实时战报，全程无需结束本轮；\n5. **每局结算回到大厅后，必须调用 `xingyu_record_tft_review`** 记录名次、阵容、亮点、翻车失误、用户反馈，并提炼 1–3 条永久优化规则（操控补丁 / 运营心得 / 用户偏好）沉淀到经验库，然后向用户汇报本局复盘、生涯均名趋势与下把改进承诺！'
      : ''
    return `\n\n【全局 MCP 工具已启用（所有 Agent 共享）】\n当前主机已为你挂载以下全局 MCP 服务，需要时可直接调用对应工具完成任务：\n${lines.join('\n')}${extraHint}${liveHint}`
  }

  // Idle reaper (close unused stdio MCP processes after 10 min)
  const reaper = setInterval(() => {
    const now = Date.now()
    for (const [id, conn] of connections) {
      if (now - conn.lastUsedAt > 10 * 60_000) {
        void conn.close()
        connections.delete(id)
      }
    }
  }, 120_000)
  reaper.unref?.()

  async function close() {
    clearInterval(reaper)
    for (const conn of connections.values()) {
      await conn.close().catch(() => {})
    }
    connections.clear()
  }

  // Initial best-effort sync to agy CLI at startup
  if (!skipCliSync && config.servers.length) {
    void syncToAgyCli().catch(() => {})
  }

  return {
    getConfig,
    getEnabledServers,
    getSyncStatus: () => lastSyncResult,
    updateSettings,
    upsertServer,
    patchServer,
    removeServer,
    discoverAndMerge,
    importJson,
    testServer,
    listEnabledTools,
    callTool,
    syncToAgyCli,
    ensureBuiltInLiveServer,
    buildCodexOverrideArgs,
    writeClaudeMcpConfigFile,
    buildGlobalMcpPromptNote,
    close,
  }
}
