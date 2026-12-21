import { readFile, rename, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'

function listening() {
  return new Promise(resolve => {
    const socket = connect(8137, '127.0.0.1')
    const finish = ok => { socket.destroy(); resolve(ok) }
    socket.setTimeout(300, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

// Only the Windows tray opts in. Standalone gateways keep using their external server.
let breeze
async function ensureBreeze() {
  if (await listening()) return
  if (!breeze) {
    const root = process.env.BREEZE || 'C:/breeze-tts'
    const voices = fileURLToPath(new URL('../../../../voice-preview/voices', import.meta.url))
    const child = spawn(root + '/bin/breeze-tts-2-v0.1.3-windows-x64-vulkan/breeze-server.exe',
      [root + '/models/breeze-tts-2-q8_0.gguf', '--host', '127.0.0.1', '--port', '8137',
        '--voices-dir', voices, '--ws-port', '-1'],
      { windowsHide: true, stdio: 'ignore', detached: false })
    breeze = child
    child.once('error', () => { if (breeze === child) breeze = undefined })
    child.once('exit', () => { if (breeze === child) breeze = undefined })
  }
  for (let i = 0; i < 100 && breeze; i++) {
    await wait(150)
    if (await listening()) return
  }
  throw voiceError('voice_unavailable')
}

const LIMIT = 240
const MAX_JOBS = 8
const MAX_AUDIO = 3 * 1024 * 1024
const MODES = new Set(['off', 'sometimes', 'always'])
const keyFor = (...parts) => JSON.stringify(parts)

function remember(map, key, value, limit) {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) map.delete(map.keys().next().value)
}

function voiceError(code, status = 503) {
  return Object.assign(new Error(code), { code, status })
}

export function spokenText(content) {
  return String(content ?? '')
    .replace(/^[\s]*(?:GPT|Gemini|DeepSeek|DSH|琪琪|奈奈|深蓝)[：:]\s*/i, '')
    .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g, ' ')
    .replace(/\[\[表情[:：][^\]]+\]\]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/（[^（）]*）|\([^()]*\)/g, '')
    .replace(/https?:\/\/\S+|[*_#\x60~>]/g, ' ')
    .replace(/\s+/g, ' ').trim()
}

function voiceId(role) {
  if (role?.site === 'chatgpt') return 'xingyu-qiqi'
  if (role?.site === 'gemini') return 'xingyu-nainai'
  if (role?.site === 'deepseek') return 'xingyu-deepseek'
  if (role?.site === 'dsh') return 'xingyu-dsh'
}

async function readAudio(response) {
  if (!response.ok || !['audio/wav', 'audio/x-wav'].includes(response.headers.get('Content-Type')?.split(';')[0])) {
    await response.body?.cancel()
    throw voiceError('voice_unavailable')
  }
  const reader = response.body?.getReader()
  if (!reader) throw voiceError('voice_unavailable')
  const chunks = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > MAX_AUDIO) throw voiceError('voice_audio_too_large')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  const wav = Buffer.concat(chunks, length)
  // Breeze sends 24 kHz mono PCM with unknown chunk sizes on its streaming response.
  if (length <= 44 || length % 2 || wav.toString('ascii', 0, 4) !== 'RIFF' ||
      wav.toString('ascii', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 ||
      wav.readUInt32LE(24) !== 24_000 || wav.readUInt16LE(34) !== 16 ||
      wav.toString('ascii', 36, 40) !== 'data') throw voiceError('voice_invalid_wave')
  wav.writeUInt32LE(length - 8, 4)
  wav.writeUInt32LE(length - 44, 40)
  return wav
}

export function createMobileVoice({ configPath, fetchAudio = fetch, random = Math.random } = {}) {
  const settings = new Map()
  const desired = new Map()
  const automaticRounds = new Map()
  const presentations = new Map()
  const cached = new Map()
  const inFlight = new Map()
  const base = 'http://127.0.0.1:8137'
  let queue = Promise.resolve()
  let writes = Promise.resolve()

  const ready = configPath ? readFile(configPath, 'utf8').then(raw => {
    for (const [key, mode] of Object.entries(JSON.parse(raw))) {
      if (MODES.has(mode)) settings.set(key, mode)
    }
  }).catch(error => { if (error.code !== 'ENOENT') console.warn('Unable to read 星语 voice preferences:', error.message) }) : Promise.resolve()

  const mode = (chat, role) => settings.get(keyFor(chat, role)) ?? 'off'
  const eligible = (message, role) => Boolean(voiceId(role) && message?.type === 'assistant' && message.status === 'received' && spokenText(message.content))
  const request = (chat, source, roles) => remember(desired, keyFor(chat, source), new Set(roles), 300)
  const hasRequest = (chat, message) => Boolean(desired.get(keyFor(chat, message.sourceMessageId))?.has(message.roleId))

  function shouldSelect(chat, message, role) {
    if (!eligible(message, role)) return false
    if (desired.get(keyFor(chat, message.sourceMessageId))?.delete(message.roleId)) return true
    const activeMode = mode(chat, role.id)
    if (activeMode === 'always') return true
    const length = spokenText(message.content).length
    const round = keyFor(chat, message.sourceMessageId || message.id)
    if (activeMode !== 'sometimes' || length < 4 || length > 140 || automaticRounds.has(round) || random() >= 0.3) return false
    remember(automaticRounds, round, true, 300)
    return true
  }

  function speak(chat, message, role) {
    if (!eligible(message, role)) return Promise.reject(voiceError('voice_no_text', 422))
    const raw = spokenText(message.content)
    const input = Array.from(raw).slice(0, LIMIT).join('')
    const key = keyFor(chat, message.id, voiceId(role), createHash('sha256').update(input).digest('hex'))
    if (cached.has(key)) {
      const bytes = cached.get(key)
      remember(cached, key, bytes, 30)
      return Promise.resolve(bytes)
    }
    if (inFlight.has(key)) return inFlight.get(key)
    if (inFlight.size >= MAX_JOBS) return Promise.reject(voiceError('voice_busy'))
    const task = queue.then(async () => {
      try {
        if (process.platform === 'win32' && process.env.XINGYU_TRAY_TTS === '1' && fetchAudio === fetch) await ensureBreeze()
        const response = await fetchAudio(base + '/v1/audio/speech', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(50_000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input, voice: voiceId(role), response_format: 'wav' }),
        })
        const bytes = await readAudio(response)
        remember(cached, key, bytes, 30)
        return bytes
      } catch { throw voiceError('voice_unavailable') }
    }).finally(() => inFlight.delete(key))
    inFlight.set(key, task)
    queue = task.catch(() => {})
    return task
  }

  const presentation = (chat, message) => {
    const entry = presentations.get(keyFor(chat, message.id))
    return entry?.content === message.content ? entry : undefined
  }

  function present(chat, message, role, explicit) {
    const key = keyFor(chat, message.id)
    const entry = { content: message.content, state: 'pending', explicit }
    remember(presentations, key, entry, 600)
    return speak(chat, message, role).then(bytes => {
      entry.state = 'ready'
      return bytes
    }, error => {
      entry.state = 'failed'
      throw error
    })
  }

  async function play(chat, message, role) {
    const existing = presentation(chat, message)
    try {
      const bytes = await speak(chat, message, role)
      remember(presentations, keyFor(chat, message.id), { content: message.content, state: 'ready', explicit: false }, 600)
      return bytes
    } catch (error) {
      if (existing?.state === 'ready') {
        existing.state = 'failed'
        existing.explicit = false
      }
      throw error
    }
  }

  function setMode(chat, role, value) {
    if (!MODES.has(value)) throw voiceError('invalid_voice_mode', 400)
    const task = writes.then(async () => {
      await ready
      const next = new Map(settings)
      const key = keyFor(chat, role)
      if (value === 'off') next.delete(key)
      else remember(next, key, value, 500)
      if (configPath) {
        await writeFile(configPath + '.tmp', JSON.stringify(Object.fromEntries(next), null, 2))
        await rename(configPath + '.tmp', configPath)
      }
      settings.clear()
      for (const [key, value] of next) settings.set(key, value)
      return value
    })
    writes = task.catch(() => {})
    return task
  }

  const truncated = message => Array.from(spokenText(message.content)).length > LIMIT
  return { ready, mode, setMode, eligible, request, hasRequest, shouldSelect, speak, present, play, presentation, truncated }
}
