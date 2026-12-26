import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { spokenText } from './mobile-voice.mjs'

const WORKER_SCRIPT = fileURLToPath(new URL('../../../../voice-engine/voice-worker.py', import.meta.url))
const MAX_TTS_CHARS = 360
const MAX_AUDIO_UPLOAD_BYTES = 15 * 1024 * 1024
const TTS_CACHE_LIMIT = 40

export const DEFAULT_ROLE_VOICES = {
  chatgpt: 'zh-CN-XiaoxiaoNeural',
  gpt: 'zh-CN-XiaoxiaoNeural',
  gemini: 'zh-CN-XiaoyiNeural',
  deepseek: 'zh-CN-YunxiNeural',
  dsh: 'zh-CN-YunjianNeural',
  other: 'zh-CN-XiaoxiaoNeural',
}

function resolvePythonLauncher() {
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
    for (const candidate of candidates) {
      if (existsSync(candidate)) return { bin: candidate, args: [] }
    }
    return { bin: 'py', args: ['-3.12'] }
  }
  return { bin: 'python3', args: [] }
}

export function voiceForRole(roleOrSite, explicitVoice) {
  if (typeof explicitVoice === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(explicitVoice.trim())) {
    return explicitVoice.trim()
  }
  const s = String(
    typeof roleOrSite === 'string'
      ? roleOrSite
      : (roleOrSite?.site || roleOrSite?.chatSite || roleOrSite?.name || ''),
  ).toLowerCase()
  if (s === 'dsh' || s.includes('dsh') || s.includes('harness')) return DEFAULT_ROLE_VOICES.dsh
  if (s.includes('deepseek') || s.includes('深蓝')) return DEFAULT_ROLE_VOICES.deepseek
  if (s.includes('gemini') || s.includes('google') || s.includes('奈奈')) return DEFAULT_ROLE_VOICES.gemini
  if (s.includes('chatgpt') || s.includes('gpt') || s.includes('openai') || s.includes('琪琪')) return DEFAULT_ROLE_VOICES.chatgpt
  return DEFAULT_ROLE_VOICES.other
}

function extFromMime(mimeType = '') {
  const clean = String(mimeType || '').split(';')[0].trim().toLowerCase()
  if (clean === 'audio/wav' || clean === 'audio/x-wav' || clean === 'audio/wave') return '.wav'
  if (clean === 'audio/mpeg' || clean === 'audio/mp3') return '.mp3'
  if (clean === 'audio/ogg' || clean === 'audio/opus') return '.ogg'
  if (clean === 'audio/mp4' || clean === 'audio/m4a' || clean === 'audio/x-m4a') return '.m4a'
  if (clean === 'audio/webm') return '.webm'
  if (clean === 'audio/flac') return '.flac'
  return '.webm'
}

function synthesizeWindowsSapi(text, outPath) {
  return new Promise((resolvePromise, reject) => {
    const safeText = String(text || '').replace(/\r?\n/g, ' ').slice(0, MAX_TTS_CHARS)
    const psScript = [
      'Add-Type -AssemblyName System.Speech;',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
      '$zh = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like "zh*" } | Select-Object -First 1;',
      'if ($zh) { $s.SelectVoice($zh.VoiceInfo.Name) };',
      '$s.SetOutputToWaveFile($env:XINGYU_TTS_OUT);',
      '$s.Speak($env:XINGYU_TTS_TEXT);',
      '$s.Dispose();',
    ].join(' ')
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', psScript], {
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, XINGYU_TTS_OUT: outPath, XINGYU_TTS_TEXT: safeText },
    })
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      reject(new Error('sapi_tts_timeout'))
    }, 25_000)
    child.once('error', err => { clearTimeout(timer); reject(err) })
    child.once('exit', code => {
      clearTimeout(timer)
      if (code === 0 && existsSync(outPath)) resolvePromise()
      else reject(new Error(`sapi_tts_failed_${code}`))
    })
  })
}

export function createVoiceService(options = {}) {
  const tempRoot = resolve(options.tempDir || join(tmpdir(), 'xingyu-v2-voice'))
  const ttsCache = new Map() // key -> { buffer, mimeType, engine }
  let worker = null
  let workerReadyPromise = null
  let nextReqId = 1
  const pending = new Map()
  let lastMeta = { asr: false, tts: false, model: process.env.XINGYU_ASR_MODEL || 'base', device: 'lazy' }

  function rememberCache(key, value) {
    ttsCache.delete(key)
    ttsCache.set(key, value)
    if (ttsCache.size > TTS_CACHE_LIMIT) ttsCache.delete(ttsCache.keys().next().value)
  }

  function cleanupWorker(reason = 'worker_closed') {
    const current = worker
    worker = null
    workerReadyPromise = null
    if (current && !current.killed) {
      try { current.kill() } catch {}
    }
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error(reason))
      pending.delete(id)
    }
  }

  function ensureWorker() {
    if (worker && !worker.killed && workerReadyPromise) return workerReadyPromise
    if (!existsSync(WORKER_SCRIPT)) {
      return Promise.reject(new Error('voice_worker_missing'))
    }
    const { bin, args } = resolvePythonLauncher()
    const child = spawn(bin, [...args, '-u', WORKER_SCRIPT, '--serve'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
      },
    })
    worker = child

    workerReadyPromise = new Promise((resolveReady, rejectReady) => {
      let settled = false
      const startupTimer = setTimeout(() => {
        if (!settled) {
          settled = true
          cleanupWorker('voice_worker_startup_timeout')
          rejectReady(new Error('voice_worker_startup_timeout'))
        }
      }, 20_000)

      const rl = createInterface({ input: child.stdout })
      rl.on('line', line => {
        const trimmed = line.trim()
        if (!trimmed) return
        let msg
        try { msg = JSON.parse(trimmed) } catch { return }
        if (!settled && msg.ready) {
          settled = true
          clearTimeout(startupTimer)
          lastMeta = { ...lastMeta, asr: Boolean(msg.asr), tts: Boolean(msg.tts) }
          resolveReady(child)
          return
        }
        const entry = pending.get(msg.id)
        if (entry) {
          clearTimeout(entry.timer)
          pending.delete(msg.id)
          if (msg.ok) entry.resolve(msg)
          else entry.reject(new Error(msg.error || 'voice_worker_error'))
        }
      })

      child.stdin?.on('error', () => {})
      child.once('error', err => {
        clearTimeout(startupTimer)
        if (!settled) { settled = true; rejectReady(err) }
        cleanupWorker(err.message)
      })
      child.once('exit', code => {
        clearTimeout(startupTimer)
        if (!settled) { settled = true; rejectReady(new Error(`voice_worker_exit_${code}`)) }
        cleanupWorker(`voice_worker_exit_${code}`)
      })
    })
    return workerReadyPromise
  }

  async function callWorker(payload, timeoutMs = 90_000) {
    const child = await ensureWorker()
    const id = nextReqId++
    return await new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        rejectCall(new Error('voice_worker_timeout'))
      }, timeoutMs)
      pending.set(id, { resolve: resolveCall, reject: rejectCall, timer })
      try {
        child.stdin.write(JSON.stringify({ ...payload, id }) + '\n')
      } catch (err) {
        clearTimeout(timer)
        pending.delete(id)
        rejectCall(err)
      }
    })
  }

  async function status() {
    try {
      const res = await callWorker({ cmd: 'ping' }, 15_000)
      lastMeta = {
        asr: Boolean(res.asr),
        tts: Boolean(res.tts),
        engine: res.engine || lastMeta.engine || 'qwen3-asr-0.6b',
        model: res.model || lastMeta.model,
        device: res.device || lastMeta.device,
        loaded: Boolean(res.loaded),
      }
      return {
        ok: true,
        asr: {
          ready: Boolean(res.asr),
          engine: lastMeta.engine,
          model: lastMeta.model,
          device: lastMeta.device,
          loaded: lastMeta.loaded,
        },
        tts: {
          ready: Boolean(res.tts) || process.platform === 'win32',
          engine: res.tts ? 'edge-tts' : (process.platform === 'win32' ? 'windows-sapi' : 'none'),
          voices: DEFAULT_ROLE_VOICES,
        },
      }
    } catch (err) {
      return {
        ok: true,
        asr: { ready: false, engine: 'unavailable', error: err.message },
        tts: {
          ready: process.platform === 'win32',
          engine: process.platform === 'win32' ? 'windows-sapi' : 'none',
          voices: DEFAULT_ROLE_VOICES,
        },
      }
    }
  }

  async function transcribe({ buffer, mimeType = 'audio/wav', language = 'zh' }) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 64) {
      throw Object.assign(new Error('audio_too_short'), { status: 400, code: 'audio_too_short' })
    }
    if (buffer.length > MAX_AUDIO_UPLOAD_BYTES) {
      throw Object.assign(new Error('audio_too_large'), { status: 413, code: 'audio_too_large' })
    }
    await mkdir(tempRoot, { recursive: true })
    const filePath = join(tempRoot, `asr-${randomUUID()}${extFromMime(mimeType)}`)
    await writeFile(filePath, buffer)
    try {
      const res = await callWorker({ cmd: 'transcribe', path: filePath, language }, 120_000)
      return {
        ok: true,
        text: String(res.text || '').trim(),
        language: res.language || language || 'zh',
        durationMs: res.durationMs || 0,
        engine: res.engine || 'faster-whisper',
      }
    } finally {
      await rm(filePath, { force: true }).catch(() => {})
    }
  }

  async function synthesize({ text, roleOrSite, voice, rate = '+0%' }) {
    const cleaned = Array.from(spokenText(text)).slice(0, MAX_TTS_CHARS).join('').trim()
    if (!cleaned) {
      throw Object.assign(new Error('voice_no_text'), { status: 422, code: 'voice_no_text' })
    }
    const chosenVoice = voiceForRole(roleOrSite, voice)
    const cacheKey = createHash('sha256').update(`${chosenVoice}|${rate}|${cleaned}`).digest('hex')
    if (ttsCache.has(cacheKey)) {
      const hit = ttsCache.get(cacheKey)
      rememberCache(cacheKey, hit)
      return hit
    }

    await mkdir(tempRoot, { recursive: true })
    const mp3Path = join(tempRoot, `tts-${randomUUID()}.mp3`)
    try {
      const res = await callWorker({ cmd: 'tts', text: cleaned, voice: chosenVoice, outPath: mp3Path, rate }, 45_000)
      const buffer = await readFile(mp3Path)
      const item = { buffer, mimeType: res.mimeType || 'audio/mpeg', engine: res.engine || `edge-tts:${chosenVoice}` }
      rememberCache(cacheKey, item)
      return item
    } catch (edgeErr) {
      if (process.platform === 'win32') {
        const wavPath = join(tempRoot, `tts-${randomUUID()}.wav`)
        try {
          await synthesizeWindowsSapi(cleaned, wavPath)
          const buffer = await readFile(wavPath)
          const item = { buffer, mimeType: 'audio/wav', engine: 'windows-sapi' }
          rememberCache(cacheKey, item)
          return item
        } finally {
          await rm(wavPath, { force: true }).catch(() => {})
        }
      }
      throw Object.assign(new Error(edgeErr?.message || 'voice_unavailable'), { status: 503, code: 'voice_unavailable' })
    } finally {
      await rm(mp3Path, { force: true }).catch(() => {})
    }
  }

  async function warmup() {
    try {
      const res = await callWorker({ cmd: 'warmup' }, 45_000)
      lastMeta = {
        ...lastMeta,
        asr: true,
        engine: res.engine || lastMeta.engine,
        model: res.model || lastMeta.model,
        device: res.device || lastMeta.device,
        loaded: true,
      }
      return { ok: true, ...lastMeta }
    } catch (err) {
      return { ok: false, error: err?.message || 'warmup_failed' }
    }
  }

  let warmupTimer = null
  if (options.autoWarmup !== false) {
    warmupTimer = setTimeout(() => {
      warmupTimer = null
      void warmup()
    }, 1200)
    warmupTimer.unref?.()
  }

  function close() {
    if (warmupTimer) {
      clearTimeout(warmupTimer)
      warmupTimer = null
    }
    cleanupWorker('service_closed')
  }

  return { status, warmup, transcribe, synthesize, close }
}
