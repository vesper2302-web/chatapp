import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { homedir, hostname, networkInterfaces } from 'node:os'
import { extname, resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { DEFAULT_PORT, DEFAULT_TOKEN_PATH, MAX_CONTROL_BYTES, readOrCreateToken, readWebSocketFrames, writeWebSocketFrame } from './openteam-daemon.mjs'
import { createMobileVoice } from './mobile-voice.mjs'
import { createVoiceService } from './voice-service.mjs'
import { createDeliveryMonitor } from './delivery-monitor.mjs'
import { buildFilesPromptSection, detectLocalClisAsync, extractReadableFileText, PROVIDER_DEFAULTS, testBackendHealth } from './local-cli-runner.mjs'
import { createLocalChatStore } from './local-store.mjs'
import { createChunkedUploadManager } from './chunked-upload.mjs'
import { createGlobalMcpManager, detectHostElevation } from './mcp-manager.mjs'
import { analyzeMessageVideos, buildVideosPromptSection, detectVideoTools, extractVideoUrls } from './video-reader.mjs'

const execFileAsync = promisify(execFile)
const ATTACHMENT_CHUNK_BYTES = 8 * 1024 * 1024
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const MAX_UPLOAD_FILES = 6
const UPLOAD_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
const DOWNLOAD_TYPES = new Set([...UPLOAD_TYPES, 'image/avif'])

const FILE_MIME_BY_EXT = {
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.jsx': 'text/javascript',
  '.py': 'text/x-python',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.toml': 'application/toml',
  '.sql': 'application/sql',
  '.log': 'text/plain',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

function inferFileMimeType(fileName, rawMime) {
  const clean = String(rawMime || '').split(';')[0].trim().toLowerCase()
  if (clean && clean !== 'application/octet-stream') return clean.slice(0, 120)
  const ext = extname(String(fileName || '')).toLowerCase()
  return FILE_MIME_BY_EXT[ext] || 'application/octet-stream'
}

function readGeneralFiles(files) {
  if (files === undefined) return undefined
  if (!Array.isArray(files) || files.length > MAX_UPLOAD_FILES) throw apiError(400, 'invalid_files')
  let total = 0
  return files.map(file => {
    if (!file || typeof file.name !== 'string' || !file.name.trim() ||
        (file.mimeType !== undefined && typeof file.mimeType !== 'string') ||
        typeof file.dataBase64 !== 'string') throw apiError(400, 'invalid_files')
    const safeName = file.name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 200)
    if (!safeName) throw apiError(400, 'invalid_files')
    const dataBase64 = file.dataBase64.replace(/\s+/g, '')
    const padding = dataBase64.endsWith('==') ? 2 : dataBase64.endsWith('=') ? 1 : 0
    const size = dataBase64.length ? (dataBase64.length / 4 * 3 - padding) : 0
    total += dataBase64.length
    if (size > MAX_UPLOAD_BYTES || total > MAX_CONTROL_BYTES - 64 * 1024) throw apiError(413, 'body_too_large')
    if (dataBase64.length % 4 || (dataBase64.length && /[^A-Za-z0-9+/]/.test(dataBase64.slice(0, dataBase64.length - padding)))) {
      throw apiError(400, 'invalid_files')
    }
    return {
      name: safeName,
      mimeType: inferFileMimeType(safeName, file.mimeType),
      size: Math.max(0, Math.round(size)),
      dataBase64,
    }
  })
}

export function selectReachableLanIps(ifaces = networkInterfaces()) {
  const ips = Object.values(ifaces)
    .flat()
    .filter(item => item && item.family === 'IPv4' && !item.internal)
    .map(item => item.address)
    .filter(ip => !ip.startsWith('169.254.') && !ip.startsWith('198.18.') && !ip.startsWith('198.19.'))
  const unique = [...new Set(ips)]
  const rank = ip => {
    if (ip.startsWith('10.')) return 0 // ZeroTier / private corporate LAN (often cross-network reachable)
    if (ip.startsWith('100.')) return 1 // Tailscale CGNAT
    if (ip.startsWith('192.168.')) return 2 // Home / Office LAN
    if (ip.startsWith('172.')) return 3
    return 4
  }
  return unique.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

function readGitShortCommit(cwd) {
  try {
    let gitPath = resolve(cwd, '.git')
    if (!existsSync(gitPath)) return 'local'
    if (statSync(gitPath).isFile()) {
      const pointer = readFileSync(gitPath, 'utf8').trim()
      const match = pointer.match(/^gitdir:\s*(.+)$/i)
      if (!match) return 'local'
      gitPath = resolve(cwd, match[1].trim())
    }
    const head = readFileSync(resolve(gitPath, 'HEAD'), 'utf8').trim()
    if (/^[0-9a-f]{7,40}$/i.test(head)) return head.slice(0, 7)
    const refMatch = head.match(/^ref:\s*(.+)$/)
    if (!refMatch) return 'local'
    const refName = refMatch[1].trim()
    const commonDirFile = resolve(gitPath, 'commondir')
    const commonDir = existsSync(commonDirFile)
      ? resolve(gitPath, readFileSync(commonDirFile, 'utf8').trim())
      : gitPath
    for (const base of [gitPath, commonDir]) {
      const refPath = resolve(base, refName)
      if (existsSync(refPath)) {
        const sha = readFileSync(refPath, 'utf8').trim()
        if (/^[0-9a-f]{7,40}$/i.test(sha)) return sha.slice(0, 7)
      }
    }
    const packedPath = resolve(commonDir, 'packed-refs')
    if (existsSync(packedPath)) {
      for (const line of readFileSync(packedPath, 'utf8').split(/\r?\n/)) {
        if (!line || line.startsWith('#') || line.startsWith('^')) continue
        const [sha, ref] = line.trim().split(/\s+/)
        if (ref === refName && /^[0-9a-f]{7,40}$/i.test(sha)) return sha.slice(0, 7)
      }
    }
    return 'local'
  } catch {
    return 'local'
  }
}

function loadBuildInfo({ versionFile, repoRoot, startedAt, pushSeq = 0 }) {
  let meta = { version: '3.0.0', notes: '' }
  try {
    const parsed = JSON.parse(readFileSync(versionFile, 'utf8'))
    if (parsed && typeof parsed === 'object') meta = { ...meta, ...parsed }
  } catch {}
  const commit = readGitShortCommit(repoRoot)
  const suffix = pushSeq > 0 ? `.r${pushSeq}` : ''
  return {
    version: String(meta.version || '3.0.0'),
    commit,
    buildId: `${meta.version || '3.0.0'}+${commit}${suffix}`,
    notes: String(meta.notes || ''),
    hostName: hostname(),
    hostPlatform: process.platform,
    startedAt,
  }
}

const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
}

function isAllowedOrigin(originHeader, hostHeader) {
  if (!originHeader || originHeader === 'null') return true
  try {
    const parsed = new URL(originHeader)
    if (['capacitor:', 'app:', 'file:', 'ionic:'].includes(parsed.protocol)) return true
    if (hostHeader && parsed.host.toLowerCase() === String(hostHeader).toLowerCase()) return true
    const h = parsed.hostname.toLowerCase()
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true
    if (/^(10\.|192\.168\.|100\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return true
    return false
  } catch {
    return false
  }
}

function apiError(status, code, message = code, retryable = false) {
  return Object.assign(new Error(message), { status, code, retryable })
}

function authorized(value, token) {
  if (typeof value !== 'string') return false
  const supplied = Buffer.from(value)
  const expected = Buffer.from(token)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

async function jsonBody(request, optional = false) {
  let size = 0
  const chunks = []
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > MAX_CONTROL_BYTES) throw apiError(413, 'body_too_large')
    chunks.push(chunk)
  }
  if (!size && optional) return {}
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString()) } catch { throw apiError(400, 'invalid_request') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw apiError(400, 'invalid_request')
  return value
}

async function rawBody(request, maxBytes = 16 * 1024 * 1024) {
  let size = 0
  const chunks = []
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maxBytes) throw apiError(413, 'body_too_large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

function readUploads(images) {
  if (images === undefined) return undefined
  if (!Array.isArray(images) || images.length > 4) throw apiError(400, 'invalid_images')
  let total = 0
  return images.map(image => {
    if (!image || !UPLOAD_TYPES.has(image.mimeType) || (image.name !== undefined && typeof image.name !== 'string') ||
        typeof image.dataBase64 !== 'string') throw apiError(400, 'invalid_images')
    const { name, mimeType, dataBase64 } = image
    const padding = dataBase64.endsWith('==') ? 2 : dataBase64.endsWith('=') ? 1 : 0
    const size = dataBase64.length / 4 * 3 - padding
    total += dataBase64.length
    if (size > MAX_UPLOAD_BYTES || total > MAX_CONTROL_BYTES - 64 * 1024) throw apiError(413, 'body_too_large')
    if (!size || dataBase64.length % 4 || /[^A-Za-z0-9+/]/.test(dataBase64.slice(0, dataBase64.length - padding))) throw apiError(400, 'invalid_images')
    return { name: name?.trim().slice(0, 200), mimeType, dataBase64 }
  })
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(value))
}

function publicRole(role, defaultSite) {
  const base = {
    id: role.id, name: role.name, site: role.modelSource === 'external' ? 'external' : role.site ?? role.chatSite ?? defaultSite,
    state: role.status, promptMode: role.promptMode ?? 'standard', siteBinding: role.siteBinding ?? null,
    activeMessageId: role.lastPromptMessageId ?? null,
    ...(role.siteHealth && { siteHealth: role.siteHealth }),
  }
  if (role.backendMode !== undefined) {
    Object.assign(base, {
      backendMode: role.backendMode,
      cliCommand: role.cliCommand ?? '',
      cliModel: role.cliModel ?? '',
      cliArgs: role.cliArgs ?? '',
      apiBaseUrl: role.apiBaseUrl ?? '',
      apiModel: role.apiModel ?? '',
      hasApiKey: Boolean(role.hasApiKey || role.apiKey),
      systemPrompt: role.systemPrompt ?? '',
    })
  }
  return base
}

function replyCoversMessage(item, messageId) {
  if (!item || !messageId) return false
  if (item.sourceMessageId === messageId) return true
  return Array.isArray(item.sourceMessageIds) && item.sourceMessageIds.includes(messageId)
}

function publicMessage(message) {
  return {
    id: message.id, seq: message.seq, type: message.type === 'user' || message.type === 'assistant' || message.type === 'topic' ? message.type : 'system',
    content: message.content, status: message.status, createdAt: message.createdAt, roleId: message.roleId, roleName: message.roleName,
    sourceMessageId: message.sourceMessageId,
    ...(Array.isArray(message.sourceMessageIds) && message.sourceMessageIds.length ? { sourceMessageIds: message.sourceMessageIds } : {}),
    replyToMessageId: message.references?.[0]?.messageId,
    ...(message.backendMode && { backendMode: message.backendMode }),
    ...(message.provider && { provider: message.provider }),
    ...(message.model && { model: message.model }),
    ...(typeof message.elapsedMs === 'number' && { elapsedMs: message.elapsedMs }),
    ...(typeof message.charCount === 'number' && { charCount: message.charCount }),
    ...(message.editedAt && { editedAt: message.editedAt }),
    ...(message.starred && { starred: true, starredAt: message.starredAt || 0 }),
    ...(message.liveUpdate && { liveUpdate: true }),
    attachments: (message.attachments ?? []).map(({ id, source, type, status, alt, width, height, mimeType, fileName, size, error, readBy }) =>
      ({ id, ...(source && { source }), type, status, alt, width, height, mimeType, fileName, ...(size !== undefined && { size }), ...(Array.isArray(readBy) && readBy.length ? { readBy } : {}), error })),
  }
}

function deliveryFor(message, messages) {
  return {
    messageId: message.id,
    deliveries: (message.targetRoleIds ?? []).map(roleId => {
      const reply = messages.find(item => item.type === 'assistant' && item.status === 'received' &&
        item.roleId === roleId && replyCoversMessage(item, message.id))
      const status = message.deliveryStatus?.[roleId]
      const state = reply ? 'replied' : ({
        pending: 'queued', dispatching: 'queued', sent: 'submitted', received: 'delivery_unknown', error: 'failed',
        delivery_unknown: 'delivery_unknown',
      })[status] ?? 'queued'
      return { roleId, state, ...(reply && { replyMessageId: reply.id }), ...(state === 'failed' && { error: 'delivery_failed' }) }
    }),
  }
}

export async function createMobileGateway(options = {}) {
  const host = options.host ?? '0.0.0.0'
  const port = options.port ?? Number(process.env.OPENTEAM_MOBILE_PORT ?? 19330)
  const token = options.token ?? readOrCreateToken(options.tokenPath ?? resolve(homedir(), '.xingyu-v3-token'))
  const daemonUrl = `http://127.0.0.1:${options.daemonPort ?? Number(process.env.OPENTEAM_DAEMON_PORT || DEFAULT_PORT)}`
  const root = resolve(options.staticRoot ?? fileURLToPath(new URL('./mobile-web/', import.meta.url)))
  const desktopRoot = resolve(options.desktopRoot ?? fileURLToPath(new URL('../../../../desktop-app/renderer/', import.meta.url)))
  const versionFile = resolve(options.versionFile ?? fileURLToPath(new URL('../../../../version.json', import.meta.url)))
  const repoRoot = resolve(options.repoRoot ?? fileURLToPath(new URL('../../../../../', import.meta.url)))
  const startedAt = new Date().toISOString()
  let pushSeq = 0
  let buildInfo = loadBuildInfo({ versionFile, repoRoot, startedAt, pushSeq })
  const standalonePolicy = options.standaloneMode ?? false // false | true | 'auto'
  const voice = createMobileVoice(options.voice)
  const voiceService = options.voiceService ?? createVoiceService()
  const videoAnalyzer = options.videoAnalyzer ?? analyzeMessageVideos
  const baseDataDir = options.dbPath && options.dbPath !== ':memory:'
    ? resolve(options.dbPath, '..')
    : (options.storePath ? resolve(options.storePath, '..') : fileURLToPath(new URL('../../../../data', import.meta.url)))
  const defaultMcpConfigPath = options.mcpConfigPath || resolve(baseDataDir, 'global-mcp.json')
  const mcpManager = options.mcpManager ?? createGlobalMcpManager({
    configPath: defaultMcpConfigPath,
    skipCliSync: Boolean(options.skipMcpCliSync),
    skipAutoDiscover: Boolean(options.skipMcpAutoDiscover),
  })
  const localStore = createLocalChatStore({
    storePath: options.storePath,
    dbPath: options.dbPath,
    vaultPath: options.vaultPath,
    disableDpapi: options.disableDpapi,
    backupsDir: options.backupsDir,
    attachmentsDir: options.attachmentsDir,
    runsDir: options.runsDir,
    runLocalCli: options.runLocalCli,
    runHttpApi: options.runHttpApi,
    autoResumeInterrupted: Boolean(options.autoResumeInterrupted),
    voiceService,
    videoAnalyzer,
    mcpManager,
  })
  const chunkedUploads = createChunkedUploadManager({
    attachmentsDir: options.attachmentsDir || resolve(baseDataDir, 'attachments'),
    tempDir: resolve(baseDataDir, 'uploads-tmp'),
    onComplete: (meta, buf) => localStore.registerExternalAttachment(meta, buf),
  })
  let usingStandalone = standalonePolicy === true
  let daemonUnavailableUntil = 0
  // Pre-warm CLI & video tool detection asynchronously at startup so first /v1/status never stalls the event loop
  void detectLocalClisAsync().catch(() => {})
  void detectVideoTools().catch(() => {})
  const peers = new Set()
  const views = new Map()
  const releasing = new Set()
  await voice.ready
  const roleView = (chatId, role, defaultSite) => {
    const override = localStore.getBackendOverride(role.id)
    const effective = usingStandalone || override ? localStore.decorateRole(role) : role
    return { ...publicRole(effective, defaultSite), voiceMode: voice.mode(chatId, role.id) }
  }
  localStore.onChange((chatId, store) => {
    if (!usingStandalone) return
    const chat = store.chatsById[chatId]
    if (chat) updateView(chat, store)
  })
  let lastRelayCheck = 0
  const initialCursor = Date.now() * 1000
  let cursor = initialCursor
  let refreshing
  const monitor = createDeliveryMonitor(options.traceFile, (chatId, messageId, roleId) =>
    command('message.resync', { chatId, messageId, roleId }))

  async function daemon(path, payload) {
    if (standalonePolicy === 'auto' && !payload && Date.now() < daemonUnavailableUntil) {
      throw apiError(503, 'daemon_unavailable', 'Local OpenTeam daemon is unavailable', true)
    }
    try {
      const response = await fetch(daemonUrl + path, payload ? {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { Authorization: `Bearer ${options.daemonToken ?? (await readFile(options.daemonTokenPath ?? DEFAULT_TOKEN_PATH, 'utf8')).trim()}`, 'Content-Type': 'application/json', 'X-OpenTeam': '1' },
        body: JSON.stringify(payload),
      } : { redirect: 'error', signal: AbortSignal.timeout(standalonePolicy === 'auto' ? 450 : 2500) })
      daemonUnavailableUntil = 0
      return await response.json()
    } catch {
      if (standalonePolicy === 'auto') daemonUnavailableUntil = Date.now() + 10_000
      throw apiError(503, 'daemon_unavailable', 'Local OpenTeam daemon is unavailable', true)
    }
  }

  async function command(action, payload) {
    const result = await daemon('/command', { id: randomUUID(), action, payload, timeoutMs: 10_000 })
    if (result.ok) return result.data
    const code = result.error?.code ?? 'control_error'
    const status = ['idempotency_conflict', 'role_busy', 'delivery_unknown'].includes(code) ? 409 : code.endsWith('_not_found') ? 404 :
      code.startsWith('invalid_') ? 400 : code === 'control_disabled' ? 403 :
        code === 'body_too_large' || code === 'attachment_too_large' ? 413 : 503
    throw apiError(status, code, result.error?.message, status === 503)
  }

  function emit(view, type, chatId, data) {
    const event = { eventId: ++cursor, type, chatId, data }
    view.events.push(event)
    if (view.events.length > 500) view.floor = view.events.shift().eventId
    let clients = 0
    for (const peer of peers) if (peer.chatId === chatId) { peer.send(event); clients++ }
    if (type === 'message.created' || type === 'message.updated') monitor.pushed(data, clients)
  }

  function broadcastGlobal(type, data) {
    const event = { eventId: ++cursor, type, data }
    let notifiedPeers = 0
    for (const peer of peers) {
      if (peer.authenticated) {
        peer.send(event)
        notifiedPeers++
      }
    }
    return { eventId: event.eventId, notifiedPeers }
  }

  async function runGit(args, timeout = 20_000) {
    const { stdout } = await execFileAsync('git', args, {
      cwd: repoRoot,
      timeout,
      windowsHide: true,
    })
    return String(stdout || '').trim()
  }

  function updateView(chat, store) {
    const roles = chat.roleIds.map(id => store.rolesById[id]).filter(Boolean).map(role => roleView(chat.id, role, store.settings.defaultChatSite))
    const messages = chat.messageIds.map(id => store.messagesById[id]).filter(Boolean)
    const view = views.get(chat.id) ?? { events: [], floor: initialCursor }
    const visible = messages.filter(item => item.type !== 'assistant' || item.status !== 'pending')
    const bySource = new Map()
    for (const item of visible) {
      const sourceIds = Array.isArray(item.sourceMessageIds) && item.sourceMessageIds.length
        ? item.sourceMessageIds
        : (item.sourceMessageId ? [item.sourceMessageId] : [])
      for (const sid of sourceIds) {
        if (!sid) continue
        const replies = bySource.get(sid) ?? []
        if (!replies.includes(item)) replies.push(item)
        bySource.set(sid, replies)
      }
    }
    const deliveries = new Map(visible.filter(item => item.type === 'user').map(item => [item.id, deliveryFor(item, bySource.get(item.id) ?? [])]))
    const byRole = new Map(roles.map(role => [role.id, role]))
    const visibleById = new Map(visible.map(item => {
      const role = byRole.get(item.roleId)
      const previous = view.messages?.get(item.id)
      const explicit = voice.hasRequest(chat.id, item)
      const live = Boolean(view.messages && (!previous || previous.status !== 'received'))
      const canSpeak = voice.eligible(item, role)
      if (canSpeak && !voice.presentation(chat.id, item) && (live || explicit) && voice.shouldSelect(chat.id, item, role)) {
        void voice.present(chat.id, item, role, explicit).catch(() => {})
      }
      const message = publicMessage(item)
      if (canSpeak) {
        message.canSpeak = true
        if (voice.truncated(item)) message.voiceTruncated = true
        const presentation = voice.presentation(chat.id, item)
        if (presentation) message.voice = { state: presentation.state, explicit: presentation.explicit }
      }
      return [item.id, message]
    }))
    if (view.messages) {
      if (view.name !== chat.name) emit(view, 'chat.updated', chat.id, { id: chat.id, name: chat.name })
      for (const id of view.messages.keys()) {
        if (!store.messagesById[id]) emit(view, 'message.deleted', chat.id, { id })
      }
      for (const [id, item] of visibleById) {
        const previous = view.messages.get(id)
        if (!previous) emit(view, 'message.created', chat.id, item)
        else {
          const fastSame =
            previous.status === item.status &&
            previous.content === item.content &&
            Boolean(previous.starred) === Boolean(item.starred) &&
            (previous.editedAt || 0) === (item.editedAt || 0) &&
            (previous.elapsedMs || 0) === (item.elapsedMs || 0) &&
            (previous.voice?.state || '') === (item.voice?.state || '') &&
            (previous.attachments?.length || 0) === 0 &&
            (item.attachments?.length || 0) === 0
          if (!fastSame && JSON.stringify(previous) !== JSON.stringify(item)) {
            emit(view, 'message.updated', chat.id, item)
          }
        }
      }
      for (const [id, item] of deliveries) {
        const prevDel = view.deliveries.get(id)
        if (prevDel && prevDel.deliveries.length === 0 && item.deliveries.length === 0) continue
        if (JSON.stringify(prevDel) !== JSON.stringify(item)) emit(view, 'delivery.updated', chat.id, item)
      }
      for (const role of roles) if (JSON.stringify(view.roles.find(item => item.id === role.id)) !== JSON.stringify(role)) emit(view, 'role.updated', chat.id, role)
    }
    Object.assign(view, { name: chat.name, messages: visibleById, deliveries, roles })
    views.set(chat.id, view)
    return view
  }

  async function serveAttachment(response, chatId, attachmentId) {
    if (usingStandalone) {
      const localAtt = localStore.getAttachment(attachmentId)
      if (!localAtt) throw apiError(404, 'attachment_not_found')
      const isInlineImage = DOWNLOAD_TYPES.has(localAtt.mimeType)
      const headers = {
        'Content-Type': isInlineImage ? localAtt.mimeType : 'application/octet-stream',
        'Content-Length': localAtt.buffer.length,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        Vary: 'Authorization',
      }
      if (!isInlineImage) {
        const encodedName = encodeURIComponent(localAtt.fileName || `${attachmentId}.bin`)
        headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodedName}`
      }
      response.writeHead(200, headers)
      return response.end(localAtt.buffer)
    }
    const readChunk = offset => command('attachment.get', { chatId, attachmentId, offset, length: ATTACHMENT_CHUNK_BYTES })
    const first = await readChunk(0)
    const { mimeType, size, fileName } = first ?? {}
    if (!DOWNLOAD_TYPES.has(mimeType) || !Number.isSafeInteger(size) || size <= 0 || typeof fileName !== 'string') {
      throw apiError(502, 'invalid_attachment')
    }
    const chunks = []
    for (let offset = 0; offset < size; offset += ATTACHMENT_CHUNK_BYTES) {
      const part = offset === 0 ? first : await readChunk(offset)
      const bytes = Buffer.from(part.dataBase64, 'base64')
      if (bytes.length !== Math.min(size - offset, ATTACHMENT_CHUNK_BYTES)) throw apiError(502, 'invalid_attachment')
      chunks.push(bytes)
    }
    response.writeHead(200, {
      'Content-Type': mimeType, 'Content-Length': size, 'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff', Vary: 'Authorization',
    })
    for (const bytes of chunks) response.write(bytes)
    response.end()
  }

  function snapshot() {
    if (standalonePolicy === true || (standalonePolicy === 'auto' && Date.now() < daemonUnavailableUntil)) {
      usingStandalone = true
      const store = localStore.getStore()
      for (const id of views.keys()) {
        const chat = store.chatsById[id]
        if (chat) updateView(chat, store)
        else views.delete(id)
      }
      return Promise.resolve({ store, bindings: [] })
    }
    if (refreshing) return refreshing
    refreshing = command('store.get', { diagnostics: true }).then(({ store, bindings, trace }) => {
      usingStandalone = false
      // Diagnostics are best effort and must never take the gateway offline.
      try { monitor.poll(store, trace) } catch { monitor.connection(false) }
      for (const id of views.keys()) {
        const chat = store.chatsById[id]
        if (chat) updateView(chat, store)
        else views.delete(id)
      }
      for (const chatId of store.chatOrder) {
        const chat = store.chatsById[chatId]
        if (!chat) continue
        for (const id of chat.messageIds) {
          const message = store.messagesById[id]
          const count = message?.clientReleaseCount
          if (!count || count >= message.targetRoleIds.length || releasing.has(id)) continue
          const previousRole = message.targetRoleIds[count - 1]
          if (message.deliveryStatus?.[previousRole] !== 'received') continue
          const view = views.get(chatId) ?? updateView(chat, store)
          const delivery = view.deliveries.get(id)
          if (delivery?.deliveries[count - 1]?.state !== 'replied' || delivery.deliveries[count]?.state !== 'queued') continue
          // updateView has already written the reply event to subscribed sockets.
          releasing.add(id)
          void command('task.advance', { chatId, messageId: id, count: count + 1 })
            .catch(() => {}).finally(() => releasing.delete(id))
        }
      }
      return { store, bindings }
    }).catch(error => {
      if (standalonePolicy === 'auto') {
        usingStandalone = true
        const store = localStore.getStore()
        for (const id of views.keys()) {
          const chat = store.chatsById[id]
          if (chat) updateView(chat, store)
          else views.delete(id)
        }
        return { store, bindings: [] }
      }
      monitor.connection(false)
      throw error
    }).finally(() => { refreshing = undefined })
    return refreshing
  }

  async function serveStatic(url, request, response) {
    if (!['GET', 'HEAD'].includes(request.method)) throw apiError(405, 'method_not_allowed')
    const rawUrlStr = String(request.url || '')
    if (/(^|\/)(?:\.\.|%2e%2e)(?:\/|$|\?)/i.test(rawUrlStr)) throw apiError(404, 'not_found')
    const rawName = decodeURIComponent(url.pathname)
    if (rawName.includes('\\') || rawName.split('/').some(part => part.startsWith('.'))) throw apiError(404, 'not_found')
    // Shared offline vendor & helper assets (KaTeX, Highlight.js, Marked, DOMPurify, rich-render.js, idb-cache.js)
    const strippedDesktop = rawName === '/desktop' || rawName.startsWith('/desktop/') ? (rawName.slice('/desktop'.length) || '/') : rawName
    const isSharedAsset = strippedDesktop.startsWith('/vendor/') || strippedDesktop === '/rich-render.js' || strippedDesktop === '/idb-cache.js'
    const isDesktopRoute = !isSharedAsset && (rawName === '/desktop' || rawName.startsWith('/desktop/'))
    const activeRoot = isDesktopRoute ? desktopRoot : root
    const name = isSharedAsset ? strippedDesktop : (isDesktopRoute ? strippedDesktop : rawName)
    const base = await realpath(activeRoot).catch(() => activeRoot)
    async function readStatic(candidate) {
      const file = await realpath(resolve(base, candidate))
      const location = relative(base, file)
      if (!location || location.startsWith('..') || isAbsolute(location)) throw apiError(404, 'not_found')
      return { file, content: await readFile(file) }
    }
    const requested = '.' + (name === '/' ? '/index.html' : name)
    const reqExt = extname(requested)
    const asset = (mime[reqExt] ? await readStatic(requested).catch(error => {
      if (error.status) throw error
    }) : undefined) ?? ((isSharedAsset || reqExt) ? (() => { throw apiError(404, 'not_found') })() : await readStatic('index.html').catch(error => {
      if (error.status) throw error
      throw apiError(404, 'not_found')
    }))
    const ext = extname(asset.file)
    const isImmutableVendor = isSharedAsset && strippedDesktop.startsWith('/vendor/')
    const isMediaAsset = ['.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.woff2', '.woff', '.ttf'].includes(ext)
    response.writeHead(200, {
      'Content-Type': mime[ext] ?? 'application/octet-stream',
      'Cache-Control': isImmutableVendor ? 'public, max-age=604800' : (isMediaAsset ? 'public, max-age=86400' : 'no-cache'),
    })
    response.end(request.method === 'HEAD' ? undefined : asset.content)
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost')
      const method = request.method
      if (!url.pathname.startsWith('/v1/')) return await serveStatic(url, request, response)
      if (method === 'GET' && url.pathname === '/v1/health') return json(response, 200, { ok: true })
      if (method === 'GET' && url.pathname === '/v1/version') return json(response, 200, buildInfo)
      if (!authorized(request.headers.authorization, `Bearer ${token}`)) throw apiError(401, 'unauthorized')
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && request.headers.origin && !isAllowedOrigin(request.headers.origin, request.headers.host)) {
        throw apiError(403, 'csrf_origin_blocked', 'Cross-origin mutating request rejected')
      }
      if (method === 'GET' && url.pathname === '/v1/status') {
        const status = standalonePolicy === true ? undefined : await daemon('/status').catch(() => undefined)
        const details = status?.extensionConnected ? await snapshot().catch(() => undefined) : undefined
        if (standalonePolicy === true || (standalonePolicy === 'auto' && !status?.extensionConnected)) {
          usingStandalone = true
          const detected = await detectLocalClisAsync()
          return json(response, 200, {
            daemonConnected: Boolean(status?.ok),
            extensionConnected: false,
            browserReady: true,
            standaloneMode: true,
            localCliReady: Boolean(detected.providers.chatgpt.available || detected.providers.gemini.available || detected.providers.deepseek.available || detected.providers.dsh?.available),
          })
        }
        const active = details?.store.currentChatId
        const chat = active && details.store.chatsById[active]
        const browserReady = Boolean(chat && chat.roleIds.length && chat.roleIds.every(id =>
          details.store.rolesById[id]?.modelSource === 'external' || details.bindings.some(binding => binding.chatId === chat.id && binding.roleId === id && binding.ready)))
        return json(response, 200, { daemonConnected: Boolean(status?.ok), extensionConnected: Boolean(status?.extensionConnected), browserReady })
      }
      if (method === 'GET' && url.pathname === '/v1/backends/detect') {
        const force = url.searchParams.get('force') === '1'
        const status = standalonePolicy === true ? undefined : await daemon('/status').catch(() => undefined)
        const detected = await detectLocalClisAsync({ force })
        return json(response, 200, {
          ...detected,
          presets: PROVIDER_DEFAULTS,
          extensionConnected: Boolean(status?.extensionConnected),
          standaloneMode: usingStandalone,
        })
      }
      if (method === 'POST' && url.pathname === '/v1/backends/test') {
        const body = await jsonBody(request)
        const result = await testBackendHealth(body)
        return json(response, 200, result)
      }
      if (method === 'GET' && url.pathname === '/v1/connection-info') {
        const actualPort = server.address()?.port ?? port
        const lanIps = selectReachableLanIps()
        const encodedToken = encodeURIComponent(token)
        return json(response, 200, {
          port: actualPort,
          hostName: buildInfo.hostName,
          hostPlatform: buildInfo.hostPlatform,
          build: buildInfo,
          localUrl: `http://127.0.0.1:${actualPort}/#token=${encodedToken}`,
          desktopUrl: `http://127.0.0.1:${actualPort}/desktop/#token=${encodedToken}`,
          lanUrls: lanIps.map(ip => `http://${ip}:${actualPort}/#token=${encodedToken}`),
          desktopLanUrls: lanIps.map(ip => `http://${ip}:${actualPort}/desktop/#token=${encodedToken}`),
        })
      }
      if (method === 'POST' && url.pathname === '/v1/updates/check') {
        try {
          await runGit(['fetch', 'origin', 'main'], 20_000)
          const currentCommit = await runGit(['rev-parse', '--short', 'HEAD'], 5_000)
          const remoteCommit = await runGit(['rev-parse', '--short', 'origin/main'], 5_000)
          const behindCount = Number(await runGit(['rev-list', '--count', 'HEAD..origin/main'], 5_000)) || 0
          const latestMessage = await runGit(['log', '-1', '--pretty=%s', 'origin/main'], 5_000)
          return json(response, 200, {
            ok: true,
            hasUpdate: behindCount > 0,
            behindCount,
            currentCommit,
            remoteCommit,
            latestMessage,
            build: buildInfo,
          })
        } catch (error) {
          return json(response, 200, {
            ok: false,
            hasUpdate: false,
            error: error?.message || '无法连接 Git 远端仓库',
            build: buildInfo,
          })
        }
      }
      if (method === 'POST' && url.pathname === '/v1/updates/notify') {
        const body = await jsonBody(request, true)
        pushSeq += 1
        buildInfo = loadBuildInfo({ versionFile, repoRoot, startedAt, pushSeq })
        const message = typeof body.message === 'string' && body.message.trim()
          ? body.message.trim().slice(0, 140)
          : (buildInfo.notes || '主机已推送最新界面与功能更新')
        const { notifiedPeers } = broadcastGlobal('app.update', {
          ...buildInfo,
          message,
          reloadRequired: true,
          pushedAt: new Date().toISOString(),
        })
        return json(response, 200, { ok: true, notifiedPeers, build: buildInfo })
      }
      if (method === 'POST' && url.pathname === '/v1/updates/apply') {
        const body = await jsonBody(request, true)
        const previousCommit = buildInfo.commit
        try {
          await runGit(['pull', '--ff-only', 'origin', 'main'], 35_000)
          pushSeq += 1
          buildInfo = loadBuildInfo({ versionFile, repoRoot, startedAt, pushSeq })
          const updated = buildInfo.commit !== previousCommit
          const message = typeof body.message === 'string' && body.message.trim()
            ? body.message.trim().slice(0, 140)
            : (updated ? `已同步新版本 ${buildInfo.version} (${buildInfo.commit})` : '已是最新版本，已通知各端刷新')
          const { notifiedPeers } = broadcastGlobal('app.update', {
            ...buildInfo,
            updated,
            message,
            reloadRequired: true,
            pushedAt: new Date().toISOString(),
          })
          return json(response, 200, { ok: true, updated, previousCommit, notifiedPeers, build: buildInfo })
        } catch (error) {
          return json(response, 500, {
            ok: false,
            error: { code: 'update_apply_failed', message: error?.message || 'git pull 失败，请检查工作区状态' },
          })
        }
      }
      if (method === 'GET' && url.pathname === '/v1/sync') {
        const sinceRev = Number(url.searchParams.get('sinceRev') ?? 0)
        return json(response, 200, { ok: true, ...localStore.getSyncDelta(sinceRev) })
      }
      if (method === 'GET' && url.pathname === '/v1/search') {
        const q = url.searchParams.get('q') || ''
        const chatId = url.searchParams.get('chatId') || ''
        const roleName = url.searchParams.get('roleName') || ''
        const starredOnly = ['1', 'true'].includes(String(url.searchParams.get('starredOnly') || '').toLowerCase())
        const hasAttachment = ['1', 'true'].includes(String(url.searchParams.get('hasAttachment') || '').toLowerCase())
        const limit = Number(url.searchParams.get('limit') ?? 40)
        return json(response, 200, {
          ok: true,
          query: q,
          filters: { chatId, roleName, starredOnly, hasAttachment },
          results: localStore.searchMessages(q, { chatId, roleName, starredOnly, hasAttachment, limit }),
        })
      }
      if (method === 'GET' && url.pathname === '/v1/bookmarks') {
        const chatId = url.searchParams.get('chatId') || ''
        const limit = Number(url.searchParams.get('limit') ?? 100)
        return json(response, 200, { ok: true, bookmarks: localStore.listBookmarks({ chatId, limit }) })
      }
      if (method === 'GET' && url.pathname === '/v1/templates') {
        return json(response, 200, { ok: true, templates: localStore.listPromptTemplates() })
      }
      if (method === 'GET' && url.pathname === '/v1/personas/presets') {
        const presets = [
          { id: 'architect', icon: '🏛️', name: '系统架构师', summary: '高可用、数据一致性与权衡取舍', systemPrompt: '你是一位资深系统架构师。回答时先给出明确架构结论，再从可扩展性、数据一致性、故障边界与演进成本四个维度分析权衡。' },
          { id: 'reviewer', icon: '🔬', name: '严谨审稿人', summary: '边界条件、竞态隐患与测试覆盖', systemPrompt: '你是一位极其严谨的资深代码与方案审稿人。重点排查边界条件、并发竞态、状态一致性、安全隐患与未覆盖异常，按严重程度列出问题与修复方案。' },
          { id: 'product', icon: '🎯', name: '产品策略专家', summary: '用户价值、路径摩擦与 ROI', systemPrompt: '你是一位产品策略专家。始终围绕用户核心诉求、交互路径摩擦、上线优先级与 ROI 拆解问题，敢于砍掉伪需求并给出最小可行方案。' },
          { id: 'refactor', icon: '🛠️', name: '代码重构大师', summary: '低耦合、性能热点与最小改动', systemPrompt: '你是一位代码重构与性能优化专家。聚焦可读性、模块解耦与复杂度热点，优先给出可立即落地的最小改动方案与清晰的边界验证点。' },
          { id: 'academic', icon: '📚', name: '学术润色顾问', summary: '逻辑严密、术语精准、表达精炼', systemPrompt: '你是一位学术与技术写作润色顾问。在保持原意的前提下提升论证逻辑严密性、术语准确性与句式流畅度，并简明列出关键修订说明。' },
          { id: 'debugger', icon: '🕵️', name: '全栈 Debug 侦探', summary: '证据链根因定位与防回归', systemPrompt: '你是一位全栈排障专家。坚持证据驱动：先列出最可能的根因假设与快速验证步骤，再给出最小止血补丁与防止回归的自动化测试用例。' },
          { id: 'redteam', icon: '🛡️', name: '安全红队专家', summary: '越权注入、密钥泄漏与滥用面', systemPrompt: '你是一位应用安全红队专家。从鉴权绕过、注入攻击、路径穿越、密钥泄漏、资源耗尽与供应链风险角度审查方案，给出具体加固措施。' },
          { id: 'concise', icon: '⚡', name: '极简直给助手', summary: '零寒暄、直击核心、3-5 要点', systemPrompt: '你是极简直给型助手。禁止寒暄和铺垫，直接给出可执行结论，回答严格控制在 3–5 个高信息密度要点内。' },
        ]
        const teams = [
          { id: 'arch-board', icon: '🏛️', name: '架构评审团', desc: '架构师 + 审稿人 + 安全红队 + 重构大师', presetIds: ['architect', 'reviewer', 'redteam', 'refactor'] },
          { id: 'product-launch', icon: '🚀', name: '产品落地组', desc: '产品策略 + 架构师 + Debug 侦探 + 极简助手', presetIds: ['product', 'architect', 'debugger', 'concise'] },
          { id: 'clear-all', icon: '🧹', name: '清空全员人设', desc: '将本群所有 AI 恢复为默认通用模式', presetIds: [] },
        ]
        return json(response, 200, { ok: true, presets, teams })
      }
      if (method === 'POST' && url.pathname === '/v1/templates') {
        const body = await jsonBody(request)
        const title = String(body?.title || '').trim()
        const text = String(body?.text || '').trim()
        if (!title || !text) throw apiError(400, 'invalid_template', '模板标题与内容不能为空')
        const template = localStore.upsertPromptTemplate({
          icon: body?.icon || '⚡',
          title,
          text,
          pinned: Boolean(body?.pinned),
          ord: body?.ord !== undefined ? Number(body.ord) : undefined,
        })
        return json(response, 201, { ok: true, template, templates: localStore.listPromptTemplates() })
      }
      const tplMatch = url.pathname.match(/^\/v1\/templates\/([^/]+)$/)
      if (tplMatch) {
        const tplId = decodeURIComponent(tplMatch[1])
        if (method === 'PATCH') {
          const body = await jsonBody(request)
          const updated = localStore.upsertPromptTemplate({
            id: tplId,
            requireExisting: true,
            icon: body?.icon,
            title: body?.title,
            text: body?.text,
            pinned: body?.pinned,
            ord: body?.ord,
          })
          if (!updated) throw apiError(404, 'template_not_found', '模板不存在')
          return json(response, 200, { ok: true, template: updated, templates: localStore.listPromptTemplates() })
        }
        if (method === 'DELETE') {
          const res = localStore.deletePromptTemplate(tplId)
          if (!res.deleted) throw apiError(404, 'template_not_found', '模板不存在')
          return json(response, 200, { ok: true, deleted: true, templates: localStore.listPromptTemplates() })
        }
      }
      if (method === 'POST' && url.pathname === '/v1/live/update') {
        const body = await jsonBody(request)
        const res = localStore.postLiveUpdate({
          chatId: body?.chatId || '',
          roleId: body?.roleId || '',
          text: body?.text || '',
        })
        return json(response, 200, res)
      }
      if (method === 'POST' && url.pathname === '/v1/live/inbox') {
        const body = await jsonBody(request)
        const res = localStore.consumeLiveInbox({
          chatId: body?.chatId || '',
          roleId: body?.roleId || '',
        })
        return json(response, 200, res)
      }
      if (method === 'GET' && url.pathname === '/v1/storage/stats') {
        return json(response, 200, { ok: true, ...localStore.getStorageStats() })
      }
      if (method === 'GET' && url.pathname === '/v1/system/diagnostics') {
        const st = localStore.getStorageStats()
        const au = localStore.auditStorage()
        const rawStore = localStore.getStore()
        const allChats = Object.values(rawStore?.chatsById || {})
        const allRoles = Object.values(rawStore?.rolesById || {})
        const mcpCfg = mcpManager.getConfig()
        const mcpServers = Array.isArray(mcpCfg?.servers) ? mcpCfg.servers : []
        const actualPort = server.address()?.port ?? port
        const pinnedChats = allChats.filter(c => c.pinned).length
        const taggedChats = allChats.filter(c => Boolean(c.tag)).length
        const totalRoles = allRoles.length
        const rolesWithApiKeyConfigured = allRoles.filter(r => Boolean(r?.apiKey || r?.hasApiKey)).length
        const diag = {
          ok: true,
          sanitized: true,
          generatedAt: new Date().toISOString(),
          app: {
            name: 'xingyu',
            channel: 'v3',
            version: buildInfo.version || '3.23.0',
            buildId: buildInfo.buildId || '',
            port: actualPort,
            standaloneMode: Boolean(standalonePolicy),
          },
          runtime: {
            nodeVersion: process.version,
            platform: process.platform,
            arch: process.arch,
            uptimeSec: Math.round(process.uptime()),
            memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
          },
          storage: {
            engine: st.engine || 'sqlite-wal',
            fts5: Boolean(st.fts5),
            integrityOk: Boolean(au.integrityOk),
            rev: Number(st.rev || 0),
            chats: Number(st.chats || 0),
            messages: Number(st.messages || 0),
            tombstones: Number(au.tombstones || 0),
            expiredTombstones: Number(au.expiredTombstones || 0),
            totalDbBytes: Number(au.totalDbBytes || 0),
            walBytes: Number(au.walBytes || 0),
            reclaimableDbBytes: Number(au.reclaimableDbBytes || 0),
            totalAttachmentCount: Number(au.totalAttachmentCount || 0),
            orphanAttachmentCount: Number(au.orphanAttachmentCount || 0),
            orphanAttachmentBytes: Number(au.orphanAttachmentBytes || 0),
            backupCount: Array.isArray(st.backups) ? st.backups.length : 0,
            lastBackupDate: st.lastBackupDate || '',
            vaultMode: st.vault?.mode || 'none',
            vaultEncrypted: Boolean(st.vault?.encrypted),
          },
          chatsSummary: {
            totalChats: allChats.length,
            pinnedChats,
            taggedChats,
            totalRoles,
            rolesWithApiKeyConfigured,
          },
          mcp: {
            enabled: Boolean(mcpCfg?.enabled),
            totalServers: mcpServers.length,
            enabledServers: mcpServers.filter(s => s.enabled !== false).length,
            servers: mcpServers.map(s => ({
              name: String(s.name || s.id || ''),
              transport: String(s.transport || 'stdio'),
              enabled: s.enabled !== false,
            })),
          },
        }
        const fmtKb = (b) => b >= 1024 * 1024 ? `${(b / (1024 * 1024)).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`
        diag.markdown = [
          `### 星语 v3 脱敏系统诊断报告`,
          `- **版本 / 端口**：\`v${diag.app.version}\` (port \`${diag.app.port}\`, standalone=${diag.app.standaloneMode})`,
          `- **运行环境**：Node \`${diag.runtime.nodeVersion}\` · \`${diag.runtime.platform}/${diag.runtime.arch}\` · Uptime \`${diag.runtime.uptimeSec}s\` · RSS \`${diag.runtime.memoryRssMb} MB\``,
          `- **SQLite WAL 存储**：完整性 \`${diag.storage.integrityOk ? 'OK' : 'WARN'}\` · FTS5 \`${diag.storage.fts5}\` · 保险箱 \`${diag.storage.vaultMode}\` · 库体积 \`${fmtKb(diag.storage.totalDbBytes)}\` (WAL \`${fmtKb(diag.storage.walBytes)}\`) · 孤儿附件 \`${diag.storage.orphanAttachmentCount}\` · 热备 \`${diag.storage.backupCount}\` 份`,
          `- **会话规模**：\`${diag.chatsSummary.totalChats}\` 群聊（置顶 \`${diag.chatsSummary.pinnedChats}\` / 标签 \`${diag.chatsSummary.taggedChats}\`） · \`${diag.storage.messages}\` 消息 · \`${diag.chatsSummary.totalRoles}\` 角色`,
          `- **全局 MCP**：enabled=\`${diag.mcp.enabled}\` · \`${diag.mcp.enabledServers}/${diag.mcp.totalServers}\` 服务启用`,
          `- **生成时间**：\`${diag.generatedAt}\`（严格脱敏，零密钥/零令牌/零本地路径）`,
        ].join('\n')
        return json(response, 200, diag)
      }
      if (method === 'GET' && url.pathname === '/v1/storage/audit') {
        return json(response, 200, { ok: true, ...localStore.auditStorage() })
      }
      if (method === 'POST' && url.pathname === '/v1/storage/cleanup') {
        const body = await jsonBody(request)
        const res = localStore.cleanupStorage({
          vacuum: body?.vacuum !== false,
          purgeTombstones: body?.purgeTombstones !== false,
          purgeOrphanAttachments: body?.purgeOrphanAttachments !== false,
          purgeAllTombstones: Boolean(body?.purgeAllTombstones),
        })
        return json(response, 200, { ...res, stats: localStore.getStorageStats() })
      }
      if (method === 'POST' && url.pathname === '/v1/storage/backup') {
        const res = localStore.createBackup('manual')
        return json(response, res.ok ? 200 : 400, { ...res, stats: localStore.getStorageStats() })
      }
      if (method === 'POST' && url.pathname === '/v1/uploads/init') {
        const body = await jsonBody(request)
        const session = chunkedUploads.initUpload({
          chatId: body.chatId || '',
          fileName: body.fileName || body.name || 'file.bin',
          mimeType: inferFileMimeType(body.fileName || body.name || '', body.mimeType),
          size: Number(body.size || 0),
        })
        return json(response, 201, { ok: true, ...session })
      }
      const uploadMatch = url.pathname.match(/^\/v1\/uploads\/([^/]+)\/(chunk|complete)$/)
      if (uploadMatch) {
        const uploadId = decodeURIComponent(uploadMatch[1])
        const sub = uploadMatch[2]
        if (sub === 'chunk' && method === 'PUT') {
          const offset = Number(url.searchParams.get('offset') ?? 0)
          const buf = await rawBody(request, 16 * 1024 * 1024)
          const progress = await chunkedUploads.writeChunk(uploadId, offset, buf)
          return json(response, 200, { ok: true, ...progress })
        }
        if (sub === 'complete' && method === 'POST') {
          const meta = await chunkedUploads.completeUpload(uploadId)
          return json(response, 201, {
            ok: true,
            attachment: {
              id: meta.id,
              type: meta.type,
              mimeType: meta.mimeType,
              fileName: meta.fileName,
              size: meta.size,
              sha256: meta.sha256,
            },
          })
        }
      }
      if (method === 'GET' && url.pathname === '/v1/voice/status') {
        return json(response, 200, await voiceService.status())
      }
      if (method === 'GET' && url.pathname === '/v1/video/status') {
        const [tools, voiceSt] = await Promise.all([detectVideoTools(), voiceService.status()])
        return json(response, 200, { ok: true, tools: tools.ready, asr: voiceSt.asr })
      }
      if (url.pathname === '/v1/mcp' && method === 'GET') {
        return json(response, 200, {
          ok: true,
          config: mcpManager.getConfig(),
          sync: mcpManager.getSyncStatus(),
          hostPrivilege: detectHostElevation(),
        })
      }
      if (url.pathname === '/v1/mcp/elevate-host' && method === 'POST') {
        const priv = detectHostElevation()
        if (priv.platform !== 'win32') {
          return json(response, 200, { ok: false, message: '仅 Windows 主机需要 UAC 管理员提权启动。', hostPrivilege: priv })
        }
        if (priv.isElevated) {
          return json(response, 200, { ok: true, alreadyElevated: true, message: '当前 Windows 主机已处于管理员权限运行状态。', hostPrivilege: priv })
        }
        const adminPs1 = fileURLToPath(new URL('../../../../Start-Xingyu-v3-Admin.ps1', import.meta.url))
        if (!existsSync(adminPs1)) {
          throw apiError(404, '未找到 Start-Xingyu-v3-Admin.ps1')
        }
        try {
          const escaped = adminPs1.replace(/'/g, "''")
          const psCmd = `Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File','${escaped}','-Silent') -Verb RunAs`
          const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-Command', psCmd], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          })
          child.unref()
          return json(response, 202, {
            ok: true,
            triggered: true,
            message: '正在以 Windows 管理员权限静默重启主机与 cua-driver（若开启了 UAC 提示请点「是」），约 3 秒后权限状态会自动变绿。',
            hostPrivilege: priv,
          })
        } catch (err) {
          return json(response, 200, {
            ok: false,
            message: `未能触发 UAC 授权窗口：${err?.message || err}。你也可以直接在 Windows 电脑双击 v3\\Start-Xingyu-v3-Admin.cmd 启动。`,
            hostPrivilege: priv,
          })
        }
      }
      if (url.pathname === '/v1/mcp' && method === 'PUT') {
        const body = await jsonBody(request)
        const updated = await mcpManager.updateSettings(body || {})
        return json(response, 200, { ok: true, ...updated })
      }
      if (url.pathname === '/v1/mcp/discover' && method === 'POST') {
        const res = await mcpManager.discoverAndMerge()
        return json(response, 200, { ok: true, ...res })
      }
      if (url.pathname === '/v1/mcp/sync' && method === 'POST') {
        const sync = await mcpManager.syncToAgyCli()
        return json(response, 200, { ok: true, sync, config: mcpManager.getConfig() })
      }
      if (url.pathname === '/v1/mcp/import-json' && method === 'POST') {
        const body = await jsonBody(request)
        try {
          const res = await mcpManager.importJson(body?.json ?? body?.mcpServers ?? body)
          return json(response, 200, { ok: true, ...res })
        } catch (err) {
          throw apiError(400, err?.message || 'invalid_mcp_json')
        }
      }
      if (url.pathname === '/v1/mcp/servers' && method === 'POST') {
        const body = await jsonBody(request)
        const res = await mcpManager.upsertServer(body || {})
        return json(response, 201, { ok: true, ...res })
      }
      const mcpServerMatch = url.pathname.match(/^\/v1\/mcp\/servers\/([^/]+?)(?:\/(test))?$/)
      if (mcpServerMatch) {
        const serverId = decodeURIComponent(mcpServerMatch[1])
        const sub = mcpServerMatch[2] || ''
        if (sub === 'test' && method === 'POST') {
          const result = await mcpManager.testServer(serverId)
          return json(response, 200, result)
        }
        if (!sub && method === 'PATCH') {
          const body = await jsonBody(request)
          const res = await mcpManager.patchServer(serverId, body || {})
          return json(response, 200, { ok: true, ...res })
        }
        if (!sub && method === 'DELETE') {
          const res = await mcpManager.removeServer(serverId)
          return json(response, 200, { ok: true, ...res })
        }
      }
      if (method === 'POST' && url.pathname === '/v1/voice/transcribe') {
        const contentType = String(request.headers['content-type'] || '').toLowerCase()
        let buffer
        let mimeType = contentType.split(';')[0].trim() || 'audio/wav'
        let language = url.searchParams.get('language') || 'zh'
        if (contentType.includes('application/json')) {
          const raw = await rawBody(request, 20 * 1024 * 1024)
          let body
          try { body = JSON.parse(raw.toString('utf8')) } catch { throw apiError(400, 'invalid_request') }
          if (!body || typeof body.audioBase64 !== 'string' || !body.audioBase64.trim()) {
            throw apiError(400, 'invalid_audio')
          }
          buffer = Buffer.from(body.audioBase64.trim(), 'base64')
          if (typeof body.mimeType === 'string' && body.mimeType.trim()) mimeType = body.mimeType.trim()
          if (typeof body.language === 'string' && body.language.trim()) language = body.language.trim()
        } else {
          buffer = await rawBody(request, 15 * 1024 * 1024)
        }
        const result = await voiceService.transcribe({ buffer, mimeType, language })
        return json(response, 200, result)
      }
      if (method === 'POST' && url.pathname === '/v1/voice/tts') {
        const body = await jsonBody(request)
        if (typeof body.text !== 'string' || !body.text.trim()) throw apiError(400, 'invalid_request')
        const audio = await voiceService.synthesize({
          text: body.text,
          roleOrSite: body.roleSite || body.roleName || '',
          voice: body.voice,
          rate: body.rate,
        })
        response.writeHead(200, {
          'Content-Type': audio.mimeType,
          'Content-Length': audio.buffer.length,
          'X-Voice-Engine': audio.engine,
          'Cache-Control': 'private, max-age=600',
        })
        return response.end(audio.buffer)
      }
      const [, , resource, id, action, itemId, tail, ...extra] = url.pathname.split('/').map(decodeURIComponent)
      if (resource !== 'chats' || extra.length) throw apiError(404, 'not_found')
      if (id && action === 'attachments' && itemId && !tail && method === 'GET') return await serveAttachment(response, id, itemId)
      const { store } = await snapshot()
      const chat = id && Object.hasOwn(store.chatsById, id) ? store.chatsById[id] : undefined
      if (!id && method === 'GET' && !action) {
        const chats = store.chatOrder.map(chatId => store.chatsById[chatId]).filter(Boolean).map(c => {
          const roles = (c.roleIds || [])
            .map(rid => store.rolesById[rid])
            .filter(Boolean)
            .map(r => ({ id: r.id, name: r.name, site: r.site || r.chatSite || 'chatgpt' }))
          let lastPreview = ''
          let lastAt = c.updatedAt || c.createdAt || 0
          for (let i = (c.messageIds?.length || 0) - 1; i >= 0; i--) {
            const m = store.messagesById[c.messageIds[i]]
            if (!m || m.status === 'pending' || m.status === 'streaming') continue
            const raw = String(m.content || '').replace(/\s+/g, ' ').trim()
            if (raw) {
              const who = m.type === 'user' ? '我' : (m.roleName || '')
              lastPreview = (who ? `${who}: ` : '') + raw.slice(0, 42)
              lastAt = m.createdAt || lastAt
              break
            }
          }
          return { id: c.id, name: c.name, pinned: Boolean(c.pinned), tag: c.tag || '', contextNote: c.contextNote || '', ...(c.kind && { kind: c.kind }), roles, lastPreview, lastAt }
        })
        const tagFilter = (url.searchParams.get('tag') || '').trim()
        const filteredChats = tagFilter ? chats.filter(c => c.tag === tagFilter) : chats
        filteredChats.sort((a, b) => Number(b.pinned) - Number(a.pinned))
        return json(response, 200, { chats: filteredChats })
      }
      if (!id && method === 'POST' && !action) {
        const body = await jsonBody(request)
        if (!usingStandalone) {
          const created = await command('chat.create', { name: body.name })
          return json(response, 201, { id: created.chat.id, name: created.chat.name })
        }
        const created = localStore.createChat({ name: body.name, kind: body.kind, roleTemplates: body.roles, tag: body.tag || '', contextNote: body.contextNote || '' })
        updateView(created, localStore.getStore())
        return json(response, 201, { id: created.id, name: created.name, kind: created.kind, tag: created.tag || '', contextNote: created.contextNote || '' })
      }
      if (id === 'import' && !action && !itemId && !tail && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const raw = await rawBody(request, 20 * 1024 * 1024)
        let parsed
        try { parsed = JSON.parse(raw.toString('utf8')) } catch { throw apiError(400, 'invalid_json') }
        const payload = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed
        const nameOverride = typeof parsed?.name === 'string' ? parsed.name : ''
        const result = localStore.importChat(payload, { nameOverride })
        updateView(result.chat, localStore.getStore())
        return json(response, 201, {
          ok: true,
          id: result.id,
          name: result.name,
          importedMessageCount: result.importedMessageCount,
          importedRoleCount: result.importedRoleCount,
          starredCount: result.starredCount,
        })
      }
      if (!chat) throw apiError(404, 'chat_not_found')
      const view = views.get(id) ?? updateView(chat, store)
      if (!action && method === 'GET') return json(response, 200, { id, name: chat.name, pinned: Boolean(chat.pinned), tag: chat.tag || '', contextNote: chat.contextNote || '', ...(chat.kind && { kind: chat.kind }), roles: view.roles, lastSeq: chat.nextMessageSeq - 1, historyClearedAt: chat.historyClearedAt, eventCursor: cursor })
      if (action === 'pin' && !itemId && !tail && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const body = await jsonBody(request).catch(() => ({}))
        const nextPinned = typeof body?.pinned === 'boolean' ? body.pinned : !Boolean(chat.pinned)
        const updated = localStore.updateChat(id, { pinned: nextPinned })
        return json(response, 200, { ok: true, ...updated })
      }
      if (action === 'roles' && itemId === 'batch-personas' && !tail && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const body = await jsonBody(request)
        const presetPrompts = {
          architect: '你是一位资深系统架构师。回答时先给出明确架构结论，再从可扩展性、数据一致性、故障边界与演进成本四个维度分析权衡。',
          reviewer: '你是一位极其严谨的资深代码与方案审稿人。重点排查边界条件、并发竞态、状态一致性、安全隐患与未覆盖异常，按严重程度列出问题与修复方案。',
          product: '你是一位产品策略专家。始终围绕用户核心诉求、交互路径摩擦、上线优先级与 ROI 拆解问题，敢于砍掉伪需求并给出最小可行方案。',
          refactor: '你是一位代码重构与性能优化专家。聚焦可读性、模块解耦与复杂度热点，优先给出可立即落地的最小改动方案与清晰的边界验证点。',
          academic: '你是一位学术与技术写作润色顾问。在保持原意的前提下提升论证逻辑严密性、术语准确性与句式流畅度，并简明列出关键修订说明。',
          debugger: '你是一位全栈排障专家。坚持证据驱动：先列出最可能的根因假设与快速验证步骤，再给出最小止血补丁与防止回归的自动化测试用例。',
          redteam: '你是一位应用安全红队专家。从鉴权绕过、注入攻击、路径穿越、密钥泄漏、资源耗尽与供应链风险角度审查方案，给出具体加固措施。',
          concise: '你是极简直给型助手。禁止寒暄和铺垫，直接给出可执行结论，回答严格控制在 3–5 个高信息密度要点内。',
        }
        const teamMap = {
          'arch-board': ['architect', 'reviewer', 'redteam', 'refactor'],
          'product-launch': ['product', 'architect', 'debugger', 'concise'],
          'clear-all': [],
        }
        const roleList = (chat.roleIds || []).map(rid => store.rolesById[rid]).filter(Boolean)
        let assignments = []
        if (typeof body?.teamId === 'string' && Object.hasOwn(teamMap, body.teamId)) {
          const seq = teamMap[body.teamId]
          assignments = roleList.map((r, idx) => ({
            roleId: r.id,
            systemPrompt: seq.length ? (presetPrompts[seq[idx % seq.length]] || '') : '',
          }))
        } else if (Array.isArray(body?.assignments)) {
          assignments = body.assignments
            .filter(a => a && typeof a.roleId === 'string' && chat.roleIds.includes(a.roleId))
            .map(a => ({ roleId: a.roleId, systemPrompt: String(a.systemPrompt ?? '') }))
        } else {
          throw apiError(400, 'invalid_batch_personas')
        }
        let updatedCount = 0
        for (const item of assignments) {
          const res = localStore.updateRole(id, item.roleId, { systemPrompt: item.systemPrompt })
          if (res) updatedCount += 1
        }
        const nextView = updateView(localStore.getStore().chatsById[id], localStore.getStore())
        return json(response, 200, { ok: true, updatedCount, roles: nextView.roles })
      }
      if (!action && !itemId && !tail && method === 'PATCH') {
        const { name, pinned, tag, contextNote } = await jsonBody(request)
        const hasName = typeof name === 'string' && name.trim().length > 0
        const hasPinned = typeof pinned === 'boolean'
        const hasTag = typeof tag === 'string'
        const hasNote = typeof contextNote === 'string'
        if (!hasName && !hasPinned && !hasTag && !hasNote) throw apiError(400, 'invalid_request')
        if (usingStandalone) {
          const updated = localStore.updateChat(id, {
            ...(hasName ? { name: name.trim() } : {}),
            ...(hasPinned ? { pinned } : {}),
            ...(hasTag ? { tag } : {}),
            ...(hasNote ? { contextNote } : {}),
          })
          return json(response, 200, updated)
        }
        const updated = await command('chat.update', { chatId: id, name: name.trim() })
        await refreshing?.catch(() => undefined)
        await snapshot().catch(() => undefined)
        return json(response, 200, updated)
      }
      if (!action && !itemId && !tail && method === 'DELETE') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const deleted = localStore.deleteChat(id)
        views.delete(id)
        return json(response, 200, deleted)
      }
      if (action === 'export' && !itemId && !tail && method === 'GET') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const rawFmt = String(url.searchParams.get('format') || 'md').toLowerCase()
        const format = rawFmt === 'json' ? 'json' : (rawFmt === 'html' ? 'html' : 'md')
        const exported = localStore.exportChat(id, format)
        const encodedName = encodeURIComponent(exported.fileName)
        response.writeHead(200, {
          'Content-Type': exported.mimeType,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodedName}`,
          'Cache-Control': 'no-store',
        })
        return response.end(exported.body)
      }
      if (action === 'analytics' && !itemId && !tail && method === 'GET') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        return json(response, 200, { ok: true, ...localStore.getChatAnalytics(id) })
      }
      if (action === 'activate' && !itemId && !tail && method === 'POST') {
        if (usingStandalone) {
          localStore.getStore().currentChatId = id
          return json(response, 202, { chatId: id, state: 'ready' })
        }
        await command('chat.activate', { chatId: id })
        return json(response, 202, { chatId: id, state: 'loading' })
      }
      if (action === 'clear' && !itemId && !tail && method === 'POST') {
        const { resetPages = false } = await jsonBody(request, true)
        if (typeof resetPages !== 'boolean') throw apiError(400, 'invalid_request')
        if (usingStandalone) {
          localStore.clearChat(id)
        } else {
          await command('chat.clear', { chatId: id, resetPages })
          await refreshing?.catch(() => undefined)
        }
        const nextCursor = ++cursor
        views.set(id, { events: [], floor: nextCursor })
        for (const peer of peers) if (peer.chatId === id) peer.send({ eventId: nextCursor, type: 'resync_required', chatId: id, data: { cleared: true } })
        return json(response, 200, { ok: true, chatId: id })
      }
      if (action === 'stop' && !itemId && !tail && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const res = localStore.stopChat(id)
        return json(response, 200, res)
      }
      if (action === 'topic' && !itemId && !tail && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const body = await jsonBody(request, true)
        const divider = localStore.insertTopicDivider(id, body.label || '新话题')
        return json(response, 201, { ok: true, message: publicMessage(divider) })
      }
      if (action === 'fork' && !itemId && !tail && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const body = await jsonBody(request, true)
        const result = localStore.forkChat(id, {
          upToMessageId: typeof body?.upToMessageId === 'string' ? body.upToMessageId.trim() : '',
          name: typeof body?.name === 'string' ? body.name.trim() : '',
        })
        return json(response, 201, {
          ok: true,
          id: result.chat.id,
          name: result.chat.name,
          copiedMessageCount: result.copiedMessageCount,
          forkedFromChatId: result.forkedFromChatId,
          forkedFromMessageId: result.forkedFromMessageId,
          chat: {
            id: result.chat.id,
            name: result.chat.name,
            kind: result.chat.kind,
            pinned: Boolean(result.chat.pinned),
          },
          roles: result.roles.map(r => ({
            id: r.id, name: r.name, site: r.site, backendMode: r.backendMode,
          })),
        })
      }
      if (action === 'messages' && !itemId && !tail && method === 'GET') {
        const beforeSeqRaw = url.searchParams.get('beforeSeq')
        const beforeSeq = beforeSeqRaw !== null ? Number(beforeSeqRaw) : 0
        const tailMode = url.searchParams.get('tail') === '1' || url.searchParams.get('tail') === 'true'
        const afterSeq = Number(url.searchParams.get('afterSeq') ?? 0)
        const limit = Number(url.searchParams.get('limit') ?? 50)
        if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isSafeInteger(beforeSeq) || beforeSeq < 0 ||
            !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw apiError(400, 'invalid_request')
        const all = [...view.messages.values()]
        const decorate = item => item.type === 'user'
          ? { ...item, deliveries: view.deliveries.get(item.id).deliveries }
          : item
        if (beforeSeq > 0) {
          const older = all.filter(item => item.seq < beforeSeq)
          const hasMoreOlder = older.length > limit
          const slice = older.slice(-limit)
          const messages = slice.map(decorate)
          return json(response, 200, {
            messages,
            oldestSeq: messages[0]?.seq ?? 0,
            nextAfterSeq: messages.at(-1)?.seq ?? 0,
            hasMoreOlder,
            hasMore: false,
            totalCount: all.length,
            rev: localStore.getRev(),
          })
        }
        if (tailMode) {
          const hasMoreOlder = all.length > limit
          const slice = all.slice(-limit)
          const messages = slice.map(decorate)
          return json(response, 200, {
            messages,
            oldestSeq: messages[0]?.seq ?? 0,
            nextAfterSeq: messages.at(-1)?.seq ?? 0,
            hasMoreOlder,
            hasMore: false,
            totalCount: all.length,
            rev: localStore.getRev(),
          })
        }
        const page = all.filter(item => item.seq > afterSeq).slice(0, limit + 1)
        const messages = page.slice(0, limit).map(decorate)
        return json(response, 200, {
          messages,
          oldestSeq: messages[0]?.seq ?? 0,
          nextAfterSeq: messages.at(-1)?.seq ?? afterSeq,
          hasMore: page.length > limit,
          hasMoreOlder: afterSeq > 0 && all.some(item => item.seq <= afterSeq),
          totalCount: all.length,
          rev: localStore.getRev(),
        })
      }
      if (action === 'messages' && !itemId && !tail && method === 'POST') {
        const { clientMessageId, text, targetRoleIds, replyToMessageId, mode, voiceRoleIds, images: inputImages, files: inputFiles, attachmentIds: inputAttachmentIds } = await jsonBody(request)
        const images = readUploads(inputImages)
        const files = readGeneralFiles(inputFiles)
        const attachmentIds = Array.isArray(inputAttachmentIds)
          ? inputAttachmentIds.filter(aid => typeof aid === 'string' && aid.trim()).map(aid => aid.trim())
          : []
        const allowEmptyTargets = usingStandalone
        if (typeof clientMessageId !== 'string' || !clientMessageId.trim() || typeof text !== 'string' || (!text.trim() && !images?.length && !files?.length && !attachmentIds.length) ||
            !Array.isArray(targetRoleIds) || (!allowEmptyTargets && !targetRoleIds.length) || !targetRoleIds.every(id => typeof id === 'string' && id) ||
            new Set(targetRoleIds).size !== targetRoleIds.length || (mode !== undefined && mode !== 'sequential' && mode !== 'parallel') ||
            (replyToMessageId !== undefined && typeof replyToMessageId !== 'string') ||
            (voiceRoleIds !== undefined && (!Array.isArray(voiceRoleIds) || voiceRoleIds.length > targetRoleIds.length ||
              !voiceRoleIds.every(roleId => targetRoleIds.includes(roleId) && view.roles.some(role => role.id === roleId && ['chatgpt', 'gemini', 'deepseek', 'dsh'].includes(role.site)))))) throw apiError(400, 'invalid_request')
        if (usingStandalone) {
          const { message } = localStore.postMessage({
            chatId: id, clientMessageId, text, targetRoleIds, replyToMessageId, mode: mode || 'sequential', images, files, attachmentIds,
          })
          if (voiceRoleIds?.length) voice.request(id, message.id, voiceRoleIds)
          return json(response, 202, {
            messageId: message.id,
            seq: message.seq,
            memo: targetRoleIds.length === 0,
            ...(message.attachments?.length && { attachments: publicMessage(message).attachments }),
            deliveries: message.targetRoleIds.map(roleId => ({ roleId, state: 'queued' })),
          })
        }
        const fileNote = files?.length
          ? buildFilesPromptSection(
            files.map(f => {
              const buf = Buffer.from(f.dataBase64, 'base64')
              return {
                fileName: f.name,
                mimeType: f.mimeType,
                size: buf.length,
                extractedText: extractReadableFileText(buf, f.name, f.mimeType),
              }
            }),
            false,
          )
          : ''
        let videoNote = ''
        if (extractVideoUrls(text).length) {
          try {
            const vr = await videoAnalyzer({ texts: [text], voiceService })
            videoNote = buildVideosPromptSection(vr)
          } catch {}
        }
        const combinedContent = [text, fileNote, videoNote].filter(part => part && part.trim()).join('\n\n')
        const { message } = await monitor.track('post', clientMessageId, undefined, () =>
          command('task.post', { chatId: id, clientMessageId, content: combinedContent, targetRoleIds, replyToMessageId, mode, publishBeforeRelay: true, images }))
        if (voiceRoleIds?.length) voice.request(id, message.id, voiceRoleIds)
        return json(response, 202, { messageId: message.id, seq: message.seq,
          ...(message.attachments?.length && { attachments: publicMessage(message).attachments }),
          deliveries: message.targetRoleIds.map(roleId => ({ roleId, state: 'queued' })) })
      }
      if (action === 'messages' && itemId && !tail && method === 'PATCH') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const body = await jsonBody(request)
        const result = localStore.editMessage(id, itemId, { content: body.content, rerun: Boolean(body.rerun) })
        return json(response, 200, { ok: true, message: publicMessage(result.message) })
      }
      if (action === 'messages' && itemId && ((!tail && method === 'DELETE') || (tail === 'delete' && method === 'POST'))) {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const result = localStore.deleteMessage(id, itemId)
        return json(response, 200, result)
      }
      if (action === 'messages' && itemId && tail === 'restore' && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const result = localStore.restoreMessage(id, itemId)
        return json(response, 200, { ok: true, message: publicMessage(result.message), rev: result.rev })
      }
      if (action === 'messages' && itemId === 'batch' && !tail && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const body = await jsonBody(request)
        const result = localStore.batchOperateMessages(id, {
          action: body?.action,
          messageIds: body?.messageIds,
        })
        return json(response, 200, {
          ...result,
          ...(result.updatedMessages ? { updatedMessages: result.updatedMessages.map(publicMessage) } : {}),
          ...(result.restoredMessages ? { restoredMessages: result.restoredMessages.map(publicMessage) } : {}),
        })
      }
      if (action === 'messages' && itemId && tail === 'star' && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const body = await jsonBody(request).catch(() => ({}))
        const result = localStore.toggleStarMessage(id, itemId, typeof body?.starred === 'boolean' ? body.starred : undefined)
        return json(response, 200, { ok: true, starred: result.starred, starredAt: result.starredAt, message: publicMessage(result.message), rev: result.rev })
      }
      if (action === 'messages' && itemId && tail === 'tts' && method === 'POST') {
        const item = view.messages.get(itemId)
        if (!item) throw apiError(404, 'message_not_found')
        const role = view.roles.find(candidate => candidate.id === item.roleId)
        try {
          const audio = await voice.play(id, item, role)
          response.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': audio.length, 'Cache-Control': 'no-store' })
          return response.end(audio)
        } catch (err) {
          if (err?.code === 'voice_no_text' || err?.status === 422) throw err
          const fallback = await voiceService.synthesize({
            text: item.content,
            roleOrSite: role || item.roleName || '',
          })
          response.writeHead(200, {
            'Content-Type': fallback.mimeType,
            'Content-Length': fallback.buffer.length,
            'X-Voice-Engine': fallback.engine,
            'Cache-Control': 'private, max-age=600',
          })
          return response.end(fallback.buffer)
        }
      }
      if (action === 'roles' && !itemId && !tail && method === 'POST') {
        if (!usingStandalone) throw apiError(400, 'extension_mode_only')
        const body = await jsonBody(request)
        const created = localStore.addRole(id, body)
        if (!created) throw apiError(404, 'chat_not_found')
        return json(response, 201, roleView(id, created, store.settings.defaultChatSite))
      }
      if (action === 'roles' && itemId && tail === 'voice' && method === 'PUT') {
        if (!view.roles.some(role => role.id === itemId && ['chatgpt', 'gemini', 'deepseek', 'dsh'].includes(role.site))) throw apiError(404, 'role_not_found')
        const { mode } = await jsonBody(request)
        return json(response, 200, { voiceMode: await voice.setMode(id, itemId, mode) })
      }
      if (action === 'messages' && itemId && tail === 'delivery' && method === 'GET') {
        const delivery = view.deliveries.get(itemId)
        if (!delivery) throw apiError(404, 'message_not_found')
        return json(response, 200, delivery)
      }
      if (action === 'messages' && itemId && tail === 'resync' && method === 'POST') {
        const { roleId } = await jsonBody(request)
        if (typeof roleId !== 'string' || !roleId.trim()) throw apiError(400, 'invalid_request')
        if (usingStandalone) {
          const targetRole = roleId.trim()
          const item = view.messages.get(itemId)
          if (!item) throw apiError(404, 'message_not_found')
          if (item.type === 'assistant' && item.status === 'received' && item.roleId === targetRole) {
            return json(response, 200, { message: item })
          }
          const matched = [...view.messages.values()].reverse().find(m =>
            m.type === 'assistant' && m.status === 'received' && m.roleId === targetRole &&
            (replyCoversMessage(m, itemId) || (item.sourceMessageId && replyCoversMessage(m, item.sourceMessageId)))
          )
          if (!matched) throw apiError(404, 'reply_not_found', '还没有这条消息的回复记录')
          return json(response, 200, { message: matched })
        }
        const { message } = await monitor.track('manual', itemId, roleId.trim(), () =>
          command('message.resync', { chatId: id, messageId: itemId, roleId: roleId.trim() }))
        return json(response, 200, { message: publicMessage(message) })
      }
      if (action === 'roles' && itemId && tail === 'retry' && method === 'POST') {
        const { messageId } = await jsonBody(request, true)
        if (messageId !== undefined && (typeof messageId !== 'string' || !messageId.trim())) throw apiError(400, 'invalid_request')
        if (usingStandalone) {
          const result = localStore.retryRole(id, itemId, messageId?.trim())
          return json(response, 202, result)
        }
        const result = await monitor.track('retry', messageId, itemId, () =>
          command('role.retry', { chatId: id, roleId: itemId, ...(messageId && { messageId: messageId.trim() }) }))
        return json(response, 202, result)
      }
      if (action === 'roles' && itemId && !tail && method === 'PATCH') {
        const body = await jsonBody(request)
        const { name, promptMode, siteBinding, backendMode, site, cliCommand, cliModel, cliArgs, apiBaseUrl, apiKey, apiModel, systemPrompt } = body
        if (usingStandalone) {
          const updatedRole = localStore.updateRole(id, itemId, {
            name, promptMode, siteBinding, backendMode, site, cliCommand, cliModel, cliArgs, apiBaseUrl, apiKey, apiModel, systemPrompt,
          })
          if (!updatedRole) throw apiError(404, 'role_not_found')
          return json(response, 200, roleView(id, updatedRole, store.settings.defaultChatSite))
        }
        if (backendMode !== undefined || site !== undefined || cliCommand !== undefined || cliModel !== undefined || cliArgs !== undefined || apiBaseUrl !== undefined || apiKey !== undefined || apiModel !== undefined || systemPrompt !== undefined) {
          localStore.setBackendOverride(itemId, { backendMode, site, cliCommand, cliModel, cliArgs, apiBaseUrl, apiKey, apiModel, systemPrompt })
        }
        const { role } = await command('role.update', { chatId: id, roleId: itemId, name, promptMode, siteBinding })
        return json(response, 200, roleView(id, role, store.settings.defaultChatSite))
      }
      if (action === 'roles' && itemId && !tail && method === 'DELETE') {
        if (!usingStandalone) throw apiError(400, 'standalone_mode_only')
        const res = localStore.deleteRole(id, itemId)
        return json(response, 200, res)
      }
      if (action === 'roles' && itemId && tail === 'new-chat' && method === 'POST') {
        if (usingStandalone) {
          const role = localStore.resetRole(id, itemId)
          if (!role) throw apiError(404, 'role_not_found')
          return json(response, 200, roleView(id, role, store.settings.defaultChatSite))
        }
        const { role } = await command('role.newChat', { chatId: id, roleId: itemId })
        return json(response, 200, roleView(id, role, store.settings.defaultChatSite))
      }
      throw apiError(404, 'not_found')
    } catch (error) {
      if (response.headersSent) return response.destroy()
      const status = error.status ?? (error instanceof URIError ? 400 : 500)
      json(response, status, { error: { code: error.code && error.status ? error.code : status === 400 ? 'invalid_request' : 'internal_error', message: error.status ? error.message : 'Request failed', retryable: error.retryable ?? status >= 500 } })
    }
  })

  server.on('upgrade', (request, socket, head) => {
    const key = request.headers['sec-websocket-key']
    if (request.url !== '/v1/events' || request.headers.upgrade?.toLowerCase() !== 'websocket' ||
        request.headers['sec-websocket-version'] !== '13' || typeof key !== 'string' ||
        !/^[A-Za-z0-9+/]{22}==$/.test(key)) return socket.destroy()
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    let authenticated = false
    let subscription = 0
    const peer = { socket, send: data => writeWebSocketFrame(socket, 1, Buffer.from(JSON.stringify(data))) }
    const authTimeout = setTimeout(() => socket.destroy(), 5000)
    peers.add(peer)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => { clearTimeout(authTimeout); peers.delete(peer) })
    readWebSocketFrames(socket, head, async raw => {
      let message
      try { message = JSON.parse(raw) } catch { return socket.destroy() }
      if (!authenticated) {
        if (message?.type !== 'auth' || !authorized(message.token, token)) return socket.destroy()
        authenticated = true
        peer.authenticated = true
        clearTimeout(authTimeout)
        return peer.send({ type: 'auth.ok', renderReceipt: true, build: buildInfo })
      }
      if (message?.type === 'ping') {
        peer.send({ type: 'pong', ts: Date.now() })
        return
      }
      if (message?.type === 'rendered' && peer.chatId && peer.chatId === message.chatId) {
        const item = views.get(peer.chatId)?.messages.get(message.messageId)
        if (item && peer.lastReceipt !== item.id) {
          peer.lastReceipt = item.id
          monitor.rendered(item)
        }
        return
      }
      if (message?.type !== 'subscribe' || typeof message.chatId !== 'string' ||
          !Number.isSafeInteger(message.afterEventId) || message.afterEventId < 0) return socket.destroy()
      const { chatId, afterEventId } = message
      const current = ++subscription
      peer.chatId = undefined
      try {
        const { store } = await snapshot()
        if (current !== subscription || socket.destroyed) return
        const chat = Object.hasOwn(store.chatsById, chatId) && store.chatsById[chatId]
        if (!chat) throw new Error('chat_not_found')
        const view = views.get(chatId) ?? updateView(chat, store)
        if (afterEventId < view.floor || afterEventId > cursor) {
          peer.send({ eventId: cursor, type: 'resync_required', chatId, data: {} })
        } else {
          for (const event of view.events) if (event.eventId > afterEventId) peer.send(event)
        }
        peer.chatId = chatId
      } catch {
        if (current === subscription) peer.send({ eventId: cursor, type: 'resync_required', chatId, data: {} })
      }
    })
  })

  const maxAttempts = options.allowPortFallback && port > 0 ? 10 : 1
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const tryPort = port === 0 ? 0 : port + attempt
    try {
      await new Promise((done, fail) => {
        server.once('error', fail)
        server.listen(tryPort, host, () => { server.off('error', fail); done() })
      })
      break
    } catch (err) {
      if (err?.code === 'EADDRINUSE' && attempt < maxAttempts - 1) continue
      throw err
    }
  }
  const boundPort = server.address().port
  if (!options.skipMcpAutoDiscover && mcpManager?.ensureBuiltInLiveServer) {
    mcpManager.ensureBuiltInLiveServer({
      url: `http://127.0.0.1:${boundPort}`,
      tokenFile: options.tokenPath || resolve(homedir(), '.xingyu-v3-token'),
      scriptPath: fileURLToPath(new URL('./xingyu-live-mcp.mjs', import.meta.url)),
    })
  }
  const timer = setInterval(() => {
    const now = Date.now()
    if ([...peers].some(peer => peer.chatId) || now - lastRelayCheck >= 1500) {
      lastRelayCheck = now
      void snapshot().catch(() => {})
    }
  }, options.pollMs ?? 200)
  timer.unref()
  return {
    port: server.address().port, token,
    close: () => new Promise(done => {
      clearInterval(timer)
      try { chunkedUploads.close() } catch {}
      try { localStore.close() } catch {}
      void mcpManager.close().catch(() => {})
      try { voiceService.close?.() } catch {}
      for (const peer of peers) peer.socket.destroy()
      server.close(() => { void monitor.flush().then(done) })
      server.closeIdleConnections?.()
    }),
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2)
  const options = {
    standaloneMode: 'auto',
    allowPortFallback: true,
    dbPath: fileURLToPath(new URL('../../../../data/xingyu-v3.db', import.meta.url)),
    traceFile: fileURLToPath(new URL('../../../../local-logs/delivery.jsonl', import.meta.url)),
    voice: { configPath: fileURLToPath(new URL('../../../../voice-preview/preferences.json', import.meta.url)) },
  }
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = args.slice(index, index + 2)
    if (!value || !['--host', '--port', '--mode'].includes(flag)) throw new Error('Usage: openteam-mobile-gateway.mjs [--host HOST] [--port PORT] [--mode auto|standalone|extension]')
    if (flag === '--port') options.port = Number(value)
    else if (flag === '--mode') options.standaloneMode = value === 'standalone' ? true : value === 'extension' ? false : 'auto'
    else options.host = value
  }
  const gateway = await createMobileGateway(options)
  const addresses = !options.host || options.host === '0.0.0.0'
    ? selectReachableLanIps()
    : [options.host]
  const encoded = encodeURIComponent(gateway.token)
  console.log(`[Desktop] http://127.0.0.1:${gateway.port}/desktop/#token=${encoded}`)
  for (const address of addresses.length ? addresses : ['127.0.0.1']) {
    const formatted = address.includes(':') ? `[${address}]` : address
    console.log(`http://${formatted}:${gateway.port}/#token=${encoded}`)
  }
}
