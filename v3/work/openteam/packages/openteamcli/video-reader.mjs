import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { extname, join } from 'node:path'

const CACHE_TTL_MS = 30 * 60_000
const MAX_CACHE_ENTRIES = 60
const MAX_VIDEOS_PER_MESSAGE = 2
const MAX_TRANSCRIPT_CHARS = 28_000
const MAX_AUDIO_DURATION_SEC = 15 * 60 // cap ASR at first 15 minutes
const ASR_CHUNK_SEC = 45
const MAX_ASR_CHUNKS = 20
const MAX_KEYFRAMES = 4
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36'

const VIDEO_FILE_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.flv', '.ts', '.m3u8'])
const SHORT_LINK_HOSTS = new Set(['b23.tv', 'v.douyin.com', 'xhslink.com', 'v.kuaishou.com', 'vm.tiktok.com', 'vt.tiktok.com', 't.cn'])

const VIDEO_URL_PATTERNS = [
  /(?:^|\.)bilibili\.com\/(?:video|bangumi\/play|festival)\//i,
  /(?:^|\.)b23\.tv\/[A-Za-z0-9]+/i,
  /(?:^|\.)youtube\.com\/(?:watch\b|shorts\/|live\/|embed\/)/i,
  /(?:^|\.)youtu\.be\/[A-Za-z0-9_-]{6,}/i,
  /(?:^|\.)douyin\.com\/(?:video|note|jingxuan|user|search)/i,
  /(?:^|\.)(?:v\.douyin\.com|iesdouyin\.com)\//i,
  /(?:^|\.)tiktok\.com\/(?:@[^/]+\/video\/|t\/)/i,
  /(?:^|\.)(?:vm|vt)\.tiktok\.com\//i,
  /(?:^|\.)xiaohongshu\.com\/(?:explore|discovery\/item)\//i,
  /(?:^|\.)xhslink\.com\//i,
  /(?:^|\.)vimeo\.com\/\d+/i,
  /(?:^|\.)v\.qq\.com\/x\//i,
  /(?:^|\.)ixigua\.com\/\d+/i,
  /(?:^|\.)(?:kuaishou\.com|v\.kuaishou\.com)\//i,
  /(?:^|\.)(?:weibo\.com\/tv\/|weibo\.tv\/)/i,
  /(?:^|\.)acfun\.cn\/v\//i,
  /(?:^|\.)twitch\.tv\/videos\/\d+/i,
  /(?:^|\.)(?:x|twitter)\.com\/[^/]+\/status\/\d+/i,
]

const videoCache = new Map() // normalizedUrl -> { expiresAt, result }
const inFlightReads = new Map() // normalizedUrl -> Promise<result>
let cachedTools = null
let cachedToolsAt = 0

function awaitWithSignal(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new Error('video_aborted'))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error('video_aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      val => { signal.removeEventListener('abort', onAbort); resolve(val) },
      err => { signal.removeEventListener('abort', onAbort); reject(err) },
    )
  })
}

export function isVideoFile(fileName = '', mimeType = '') {
  const ext = extname(String(fileName || '')).toLowerCase()
  const mime = String(mimeType || '').toLowerCase()
  return VIDEO_FILE_EXTS.has(ext) || mime.startsWith('video/')
}

function cleanExtractedUrl(raw) {
  let u = String(raw || '').trim()
  while (u.length && /[)\]}>.,;!?'"，。！？；：、）》」』】]+$/.test(u)) {
    u = u.slice(0, -1)
  }
  return u
}

export function isLikelyVideoUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const hostPath = `${parsed.hostname}${parsed.pathname}${parsed.search}`
  if (VIDEO_URL_PATTERNS.some(re => re.test(hostPath))) return true
  const pathExt = extname(parsed.pathname || '').toLowerCase()
  if (VIDEO_FILE_EXTS.has(pathExt)) return true
  return false
}

export function extractVideoUrls(text = '') {
  const str = String(text || '')
  if (!str) return []
  const matches = str.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi) || []
  const seen = new Set()
  const out = []
  for (const m of matches) {
    const cleaned = cleanExtractedUrl(m)
    if (!cleaned || seen.has(cleaned)) continue
    if (!isLikelyVideoUrl(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
    if (out.length >= MAX_VIDEOS_PER_MESSAGE) break
  }
  return out
}

function isDisallowedHost(rawUrl, allowLocalUrls = false) {
  if (allowLocalUrls) return false
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return true
  }
  const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local')) return true
  if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true
  if (/^(fc|fd|fe80)/i.test(h)) return true
  return false
}

function findExecutableInDirs(names, dirs) {
  for (const dir of dirs) {
    if (!dir) continue
    for (const name of names) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function findWinGetFfmpeg() {
  if (process.platform !== 'win32') return null
  const pkgRoot = join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages')
  if (!existsSync(pkgRoot)) return null
  try {
    const dirs = readdirSync(pkgRoot).filter(d => /ffmpeg/i.test(d))
    for (const d of dirs) {
      const base = join(pkgRoot, d)
      const direct = join(base, 'bin', 'ffmpeg.exe')
      if (existsSync(direct)) return direct
      for (const sub of readdirSync(base)) {
        const nested = join(base, sub, 'bin', 'ffmpeg.exe')
        if (existsSync(nested)) return nested
      }
    }
  } catch {}
  return null
}

function runProcess(bin, args, { timeoutMs = 45_000, cwd, signal, maxOutputBytes = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, args, {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolvePromise(value)
    }
    const onAbort = () => {
      try { child.kill() } catch {}
      finish(new Error('video_aborted'))
    }
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(new Error(`${bin} timeout after ${Math.round(timeoutMs / 1000)}s`))
    }, timeoutMs)

    child.stdout?.on('data', chunk => {
      if (stdout.length < maxOutputBytes) stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', chunk => {
      if (stderr.length < maxOutputBytes) stderr += chunk.toString('utf8')
    })
    child.once('error', err => finish(err))
    child.once('exit', code => {
      finish(null, { code: code ?? 1, stdout, stderr })
    })
  })
}

async function probeBinary(bin, args = ['--version']) {
  try {
    const res = await runProcess(bin, args, { timeoutMs: 5000 })
    return res.code === 0
  } catch {
    return false
  }
}

export async function detectVideoTools(force = false) {
  if (!force && cachedTools && Date.now() - cachedToolsAt < 5 * 60_000) return cachedTools
  const pathDirs = String(process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
  const home = homedir()
  const extraDirs = process.platform === 'win32'
    ? [
        join(process.env.APPDATA || '', 'Python', 'Python312', 'Scripts'),
        join(process.env.APPDATA || '', 'Python', 'Python311', 'Scripts'),
        join(process.env.APPDATA || '', 'Python', 'Python313', 'Scripts'),
        join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'Scripts'),
        join(home, 'scoop', 'shims'),
        join(home, '.local', 'bin'),
        'C:\\ffmpeg\\bin',
      ]
    : ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')]

  // Locate ffmpeg
  let ffmpeg = process.env.XINGYU_FFMPEG_BIN && existsSync(process.env.XINGYU_FFMPEG_BIN)
    ? process.env.XINGYU_FFMPEG_BIN
    : findExecutableInDirs(process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg'], [...pathDirs, ...extraDirs]) || findWinGetFfmpeg()
  if (!ffmpeg && await probeBinary('ffmpeg', ['-version'])) ffmpeg = 'ffmpeg'

  // Locate yt-dlp (exe or python -m yt_dlp)
  let ytdlp = null
  if (process.env.XINGYU_YTDLP_BIN && existsSync(process.env.XINGYU_YTDLP_BIN)) {
    ytdlp = { bin: process.env.XINGYU_YTDLP_BIN, prefixArgs: [] }
  } else {
    const direct = findExecutableInDirs(process.platform === 'win32' ? ['yt-dlp.exe', 'yt-dlp.cmd'] : ['yt-dlp'], [...pathDirs, ...extraDirs])
    if (direct) {
      ytdlp = { bin: direct, prefixArgs: [] }
    } else if (await probeBinary('yt-dlp', ['--version'])) {
      ytdlp = { bin: 'yt-dlp', prefixArgs: [] }
    } else if (process.platform === 'win32' && await probeBinary('py', ['-3.12', '-m', 'yt_dlp', '--version'])) {
      ytdlp = { bin: 'py', prefixArgs: ['-3.12', '-m', 'yt_dlp'] }
    } else if (await probeBinary('python3', ['-m', 'yt_dlp', '--version'])) {
      ytdlp = { bin: 'python3', prefixArgs: ['-m', 'yt_dlp'] }
    } else if (await probeBinary('python', ['-m', 'yt_dlp', '--version'])) {
      ytdlp = { bin: 'python', prefixArgs: ['-m', 'yt_dlp'] }
    }
  }

  cachedTools = {
    ffmpeg: ffmpeg || null,
    ytdlp,
    ready: {
      ffmpeg: Boolean(ffmpeg),
      ytdlp: Boolean(ytdlp),
    },
  }
  cachedToolsAt = Date.now()
  return cachedTools
}

export function formatTimestamp(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = n => String(n).padStart(2, '0')
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      try { return String.fromCodePoint(Number(n)) } catch { return '' }
    })
}

export function parseVttOrSrtToTranscript(rawText = '') {
  const lines = String(rawText || '').replace(/\r/g, '').split('\n')
  const segments = []
  let currentTs = ''
  let lastLine = ''
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line === 'WEBVTT' || line.startsWith('Kind:') || line.startsWith('Language:') || line.startsWith('NOTE') || /^\d+$/.test(line)) {
      continue
    }
    const tsMatch = line.match(/^(\d{1,2}:)?(\d{2}:\d{2})[.,]\d+\s*-->/)
    if (tsMatch) {
      currentTs = (tsMatch[1] || '') + tsMatch[2]
      continue
    }
    const cleaned = decodeHtmlEntities(line.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    if (!cleaned || cleaned === lastLine) continue
    lastLine = cleaned
    if (currentTs && (!segments.length || segments[segments.length - 1].ts !== currentTs)) {
      segments.push({ ts: currentTs, text: cleaned })
    } else if (segments.length) {
      segments[segments.length - 1].text += ' ' + cleaned
    } else {
      segments.push({ ts: '00:00', text: cleaned })
    }
  }
  return segments.map(s => `[${s.ts}] ${s.text}`).join('\n').trim()
}

export function parseJson3ToTranscript(rawText = '') {
  try {
    const data = JSON.parse(rawText)
    const events = Array.isArray(data?.events) ? data.events : []
    const out = []
    let lastText = ''
    for (const ev of events) {
      if (!Array.isArray(ev?.segs)) continue
      const text = ev.segs.map(s => s?.utf8 || '').join('').replace(/\s+/g, ' ').trim()
      if (!text || text === lastText) continue
      lastText = text
      const ts = formatTimestamp((Number(ev.tStartMs) || 0) / 1000)
      out.push(`[${ts}] ${text}`)
    }
    return out.join('\n').trim()
  } catch {
    return ''
  }
}

export function parseXmlCaptionsToTranscript(xml = '') {
  const matches = [...String(xml || '').matchAll(/<text\b[^>]*start="([^"]+)"[^>]*>([\s\S]*?)<\/text>/g)]
  if (!matches.length) return ''
  const out = []
  let lastText = ''
  for (const m of matches) {
    const ts = formatTimestamp(Number(m[1]) || 0)
    const text = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    if (!text || text === lastText) continue
    lastText = text
    out.push(`[${ts}] ${text}`)
  }
  return out.join('\n').trim()
}

async function fetchTextWithTimeout(url, { headers = {}, timeoutMs = 12_000, signal } = {}) {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_UA, ...headers },
    })
    return { ok: res.ok, status: res.status, url: res.url || url, contentType: res.headers.get('content-type') || '', text: await res.text() }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function expandShortUrl(url, signal) {
  let host = ''
  try { host = new URL(url).hostname.toLowerCase() } catch { return url }
  if (!SHORT_LINK_HOSTS.has(host)) return url
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: controller.signal, headers: { 'User-Agent': BROWSER_UA } })
    try { await res.body?.cancel() } catch {}
    return res.url || url
  } catch {
    return url
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

function detectPlatform(url) {
  try {
    const h = new URL(url).hostname.toLowerCase()
    if (h.includes('bilibili.com') || h === 'b23.tv') return 'Bilibili'
    if (h.includes('youtube.com') || h === 'youtu.be') return 'YouTube'
    if (h.includes('douyin.com')) return '抖音'
    if (h.includes('tiktok.com')) return 'TikTok'
    if (h.includes('xiaohongshu.com') || h === 'xhslink.com') return '小红书'
    if (h.includes('vimeo.com')) return 'Vimeo'
    if (h.includes('kuaishou.com')) return '快手'
    if (h.includes('weibo')) return '微博'
    if (h.includes('x.com') || h.includes('twitter.com')) return 'X/Twitter'
    if (VIDEO_FILE_EXTS.has(extname(new URL(url).pathname).toLowerCase())) return '直链视频'
    return h
  } catch {
    return '视频'
  }
}

async function tryNativeBilibili(url, signal) {
  const bvMatch = url.match(/\/video\/(BV[0-9A-Za-z]+)/i) || url.match(/\b(BV[0-9A-Za-z]{10,})\b/)
  const avMatch = !bvMatch && url.match(/\/video\/av(\d+)/i)
  if (!bvMatch && !avMatch) return null
  const apiUrl = bvMatch
    ? `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvMatch[1])}`
    : `https://api.bilibili.com/x/web-interface/view?aid=${encodeURIComponent(avMatch[1])}`
  try {
    const res = await fetchTextWithTimeout(apiUrl, { headers: { Referer: 'https://www.bilibili.com/' }, signal })
    const json = JSON.parse(res.text)
    if (json?.code !== 0 || !json?.data) return null
    const d = json.data
    const out = {
      platform: 'Bilibili',
      url,
      title: d.title || '',
      author: d.owner?.name || '',
      durationSec: Number(d.duration) || 0,
      description: String(d.desc || '').trim(),
      thumbnailUrl: d.pic || '',
      transcript: '',
      method: 'Bilibili API',
    }
    if (d.cid && (d.bvid || d.aid)) {
      try {
        const subApi = d.bvid
          ? `https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(d.bvid)}&cid=${encodeURIComponent(d.cid)}`
          : `https://api.bilibili.com/x/player/v2?aid=${encodeURIComponent(d.aid)}&cid=${encodeURIComponent(d.cid)}`
        const subRes = await fetchTextWithTimeout(subApi, { headers: { Referer: 'https://www.bilibili.com/' }, timeoutMs: 8000, signal })
        const subJson = JSON.parse(subRes.text)
        const list = subJson?.data?.subtitle?.subtitles || []
        const preferred = list.find(s => /^zh/i.test(s.lan || '')) || list.find(s => /^ai-zh/i.test(s.lan || '')) || list[0]
        if (preferred?.subtitle_url) {
          const fullSubUrl = preferred.subtitle_url.startsWith('//') ? `https:${preferred.subtitle_url}` : preferred.subtitle_url
          const trackRes = await fetchTextWithTimeout(fullSubUrl, { timeoutMs: 8000, signal })
          const track = JSON.parse(trackRes.text)
          if (Array.isArray(track?.body) && track.body.length) {
            out.transcript = track.body
              .map(item => `[${formatTimestamp(item.from)}] ${String(item.content || '').trim()}`)
              .filter(Boolean)
              .join('\n')
            out.method = 'Bilibili 字幕'
          }
        }
      } catch {}
    }
    return out
  } catch {
    return null
  }
}

async function tryNativeYouTube(url, signal) {
  let videoId = ''
  try {
    const parsed = new URL(url)
    if (parsed.hostname.includes('youtu.be')) {
      videoId = parsed.pathname.replace(/^\/+/, '').split('/')[0]
    } else if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/live/') || parsed.pathname.startsWith('/embed/')) {
      videoId = parsed.pathname.split('/')[2] || ''
    } else {
      videoId = parsed.searchParams.get('v') || ''
    }
  } catch {}
  if (!videoId) return null
  try {
    const page = await fetchTextWithTimeout(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=zh-CN`, {
      headers: { 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
      timeoutMs: 14_000,
      signal,
    })
    const marker = 'ytInitialPlayerResponse = '
    const startIdx = page.text.indexOf(marker)
    if (startIdx < 0) return null
    const jsonStart = startIdx + marker.length
    let depth = 0
    let inStr = false
    let esc = false
    let endIdx = -1
    for (let i = jsonStart; i < Math.min(page.text.length, jsonStart + 800_000); i++) {
      const ch = page.text[i]
      if (inStr) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') inStr = false
      } else {
        if (ch === '"') inStr = true
        else if (ch === '{') depth++
        else if (ch === '}') {
          depth--
          if (depth === 0) { endIdx = i + 1; break }
        }
      }
    }
    if (endIdx < 0) return null
    const player = JSON.parse(page.text.slice(jsonStart, endIdx))
    const vd = player?.videoDetails || {}
    const out = {
      platform: 'YouTube',
      url,
      title: vd.title || '',
      author: vd.author || '',
      durationSec: Number(vd.lengthSeconds) || 0,
      description: String(vd.shortDescription || '').trim(),
      thumbnailUrl: vd.thumbnail?.thumbnails?.at(-1)?.url || '',
      transcript: '',
      method: 'YouTube 页面信息',
    }
    const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []
    if (tracks.length) {
      const pick =
        tracks.find(t => /^zh(-Hans|-CN)?$/i.test(t.languageCode || '') && t.kind !== 'asr') ||
        tracks.find(t => /^zh/i.test(t.languageCode || '')) ||
        tracks.find(t => /^en/i.test(t.languageCode || '') && t.kind !== 'asr') ||
        tracks.find(t => /^en/i.test(t.languageCode || '')) ||
        tracks[0]
      if (pick?.baseUrl) {
        try {
          const capUrl = pick.baseUrl.includes('fmt=') ? pick.baseUrl : `${pick.baseUrl}&fmt=json3`
          const capRes = await fetchTextWithTimeout(capUrl, { timeoutMs: 10_000, signal })
          const parsedText = capRes.text.trim().startsWith('{')
            ? parseJson3ToTranscript(capRes.text)
            : parseXmlCaptionsToTranscript(capRes.text)
          if (parsedText) {
            out.transcript = parsedText
            out.method = `YouTube 字幕 (${pick.languageCode || 'auto'})`
          }
        } catch {}
      }
    }
    return out
  } catch {
    return null
  }
}

async function tryGenericPageMetadata(url, signal) {
  try {
    const res = await fetchTextWithTimeout(url, { timeoutMs: 10_000, signal })
    if (!res.ok || !res.contentType.includes('html')) return null
    const html = res.text.slice(0, 200_000)
    const meta = (prop) => {
      const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i')
      const reRev = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i')
      return decodeHtmlEntities((html.match(re) || html.match(reRev))?.[1] || '').trim()
    }
    const titleTag = decodeHtmlEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ')).trim()
    const title = meta('og:title') || titleTag
    const description = meta('og:description') || meta('description')
    const thumbnailUrl = meta('og:image')
    if (!title && !description) return null
    return {
      platform: detectPlatform(url),
      url,
      title,
      author: meta('author') || '',
      durationSec: 0,
      description,
      thumbnailUrl,
      transcript: '',
      method: '网页元信息',
    }
  } catch {
    return null
  }
}

async function tryYtDlpMetadataAndSubs(url, tools, workDir, signal) {
  if (!tools.ytdlp) return null
  const outTpl = join(workDir, 'subitem')
  const args = [
    ...tools.ytdlp.prefixArgs,
    '--no-playlist',
    '--no-warnings',
    '--socket-timeout', '15',
    '--skip-download',
    '--write-subs',
    '--write-auto-subs',
    '--sub-langs', 'zh-Hans,zh-CN,zh.*,zh,en.*,en',
    '--sub-format', 'vtt/srt/json3/best',
    '--dump-single-json',
    '-o', outTpl,
    url,
  ]
  const res = await runProcess(tools.ytdlp.bin, args, { timeoutMs: 45_000, cwd: workDir, signal })
  let info = null
  if (res.stdout) {
    const jsonLine = res.stdout.trim().split('\n').reverse().find(l => l.trim().startsWith('{'))
    if (jsonLine) {
      try { info = JSON.parse(jsonLine) } catch {}
    }
  }
  let transcript = ''
  try {
    const files = await readdir(workDir)
    const subFiles = files.filter(f => /\.(vtt|srt|json3)$/i.test(f))
    // Prefer Chinese subtitles first
    subFiles.sort((a, b) => {
      const score = name => (/zh/i.test(name) ? 0 : /en/i.test(name) ? 1 : 2)
      return score(a) - score(b)
    })
    for (const sf of subFiles) {
      const content = await readFile(join(workDir, sf), 'utf8').catch(() => '')
      const parsed = sf.toLowerCase().endsWith('.json3')
        ? parseJson3ToTranscript(content)
        : parseVttOrSrtToTranscript(content)
      if (parsed) {
        transcript = parsed
        break
      }
    }
  } catch {}
  if (!info && !transcript) return null
  const chapters = Array.isArray(info?.chapters) && info.chapters.length
    ? info.chapters.slice(0, 30).map(c => `[${formatTimestamp(c.start_time)}] ${c.title || ''}`).join('\n')
    : ''
  return {
    platform: info?.extractor_key || detectPlatform(url),
    url,
    title: info?.title || '',
    author: info?.uploader || info?.channel || '',
    durationSec: Number(info?.duration) || 0,
    description: String(info?.description || '').trim(),
    chapters,
    thumbnailUrl: info?.thumbnail || '',
    transcript,
    method: transcript ? 'yt-dlp 字幕提取' : 'yt-dlp 元信息',
  }
}

async function transcribeMediaFileWithFfmpegAndAsr(mediaPath, tools, workDir, voiceService, signal) {
  if (!tools.ffmpeg || !voiceService?.transcribe) return ''
  const chunksDir = join(workDir, 'chunks')
  await mkdir(chunksDir, { recursive: true })
  const chunkTpl = join(chunksDir, 'chunk-%03d.wav')
  const ffArgs = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', mediaPath,
    '-t', String(MAX_AUDIO_DURATION_SEC),
    '-vn',
    '-ac', '1',
    '-ar', '16000',
    '-f', 'segment',
    '-segment_time', String(ASR_CHUNK_SEC),
    '-reset_timestamps', '1',
    chunkTpl,
  ]
  const ffRes = await runProcess(tools.ffmpeg, ffArgs, { timeoutMs: 90_000, cwd: workDir, signal })
  if (ffRes.code !== 0) return ''

  const chunkFiles = (await readdir(chunksDir))
    .filter(f => f.endsWith('.wav'))
    .sort()
    .slice(0, MAX_ASR_CHUNKS)
  if (!chunkFiles.length) return ''

  const lines = []
  for (let i = 0; i < chunkFiles.length; i++) {
    if (signal?.aborted) break
    const buf = await readFile(join(chunksDir, chunkFiles[i]))
    if (buf.length < 1024) continue
    try {
      const asr = await voiceService.transcribe({ buffer: buf, mimeType: 'audio/wav', language: 'auto' })
      const text = String(asr?.text || '').trim()
      if (text) {
        lines.push(`[${formatTimestamp(i * ASR_CHUNK_SEC)}] ${text}`)
      }
    } catch (err) {
      console.warn(`[video-reader] ASR chunk ${i} failed: ${err?.message || err}`)
    }
  }
  return lines.join('\n').trim()
}

async function extractKeyframesWithFfmpeg(mediaPath, tools, workDir, signal) {
  if (!tools.ffmpeg) return []
  const framesDir = join(workDir, 'frames')
  await mkdir(framesDir, { recursive: true })
  const frameTpl = join(framesDir, 'frame-%02d.jpg')
  // Sample ~1 frame every 12s up to MAX_KEYFRAMES, capped at 768px width
  const ffArgs = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', mediaPath,
    '-vf', `fps=1/12,scale='min(768,iw)':-2`,
    '-frames:v', String(MAX_KEYFRAMES),
    '-q:v', '6',
    frameTpl,
  ]
  const res = await runProcess(tools.ffmpeg, ffArgs, { timeoutMs: 35_000, cwd: workDir, signal })
  let files = res.code === 0
    ? (await readdir(framesDir)).filter(f => f.endsWith('.jpg')).sort().slice(0, MAX_KEYFRAMES)
    : []
  // Short videos (< 12s) may yield 0 frames with fps=1/12; fall back to grabbing the opening frame
  if (!files.length) {
    const fallbackPath = join(framesDir, 'frame-01.jpg')
    const fb = await runProcess(tools.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', mediaPath,
      '-vf', `scale='min(768,iw)':-2`,
      '-frames:v', '1',
      '-q:v', '6',
      fallbackPath,
    ], { timeoutMs: 20_000, cwd: workDir, signal })
    if (fb.code === 0) {
      files = (await readdir(framesDir)).filter(f => f.endsWith('.jpg')).sort().slice(0, MAX_KEYFRAMES)
    }
  }
  const out = []
  for (const f of files) {
    try {
      const buf = await readFile(join(framesDir, f))
      if (buf.length > 200 && buf.length <= 2 * 1024 * 1024) {
        out.push({ fileName: f, mimeType: 'image/jpeg', buffer: buf })
      }
    } catch {}
  }
  return out
}

async function downloadAudioWithYtDlp(url, tools, workDir, signal) {
  if (!tools.ytdlp) return null
  const outTpl = join(workDir, 'audio.%(ext)s')
  const args = [
    ...tools.ytdlp.prefixArgs,
    '--no-playlist',
    '--no-warnings',
    '--socket-timeout', '20',
    '--max-filesize', '80M',
    '-f', 'worstaudio[ext=m4a]/bestaudio[filesize<60M]/bestaudio/best',
    '-o', outTpl,
    url,
  ]
  const res = await runProcess(tools.ytdlp.bin, args, { timeoutMs: 120_000, cwd: workDir, signal })
  if (res.code !== 0) return null
  const files = (await readdir(workDir)).filter(f => f.startsWith('audio.') && !f.endsWith('.part'))
  if (!files.length) return null
  const fullPath = join(workDir, files[0])
  const st = await stat(fullPath).catch(() => null)
  if (!st || st.size < 512) return null
  return fullPath
}

async function fetchThumbnailImage(thumbnailUrl, signal) {
  if (!thumbnailUrl || !/^https?:\/\//i.test(thumbnailUrl)) return null
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetch(thumbnailUrl, { redirect: 'follow', signal: controller.signal, headers: { 'User-Agent': BROWSER_UA } })
    if (!res.ok) return null
    const ct = (res.headers.get('content-type') || '').toLowerCase()
    if (!ct.startsWith('image/')) return null
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 256 || buf.length > 2 * 1024 * 1024) return null
    const mimeType = ct.includes('png') ? 'image/png' : ct.includes('webp') ? 'image/webp' : 'image/jpeg'
    return { fileName: `video-cover.${mimeType.split('/')[1]}`, mimeType, buffer: buf }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

function mergeVideoInfo(base, next) {
  if (!next) return base
  return {
    platform: next.platform || base.platform,
    url: base.url,
    resolvedUrl: next.resolvedUrl || base.resolvedUrl || base.url,
    title: base.title || next.title || '',
    author: base.author || next.author || '',
    durationSec: base.durationSec || next.durationSec || 0,
    description: (next.description?.length || 0) > (base.description?.length || 0) ? next.description : base.description,
    chapters: base.chapters || next.chapters || '',
    thumbnailUrl: base.thumbnailUrl || next.thumbnailUrl || '',
    transcript: base.transcript || next.transcript || '',
    method: base.transcript ? base.method : (next.transcript ? next.method : (base.method || next.method)),
    keyframes: base.keyframes?.length ? base.keyframes : (next.keyframes || []),
    warning: base.warning || next.warning || '',
  }
}

function rememberVideoCache(key, result) {
  videoCache.delete(key)
  videoCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, result })
  if (videoCache.size > MAX_CACHE_ENTRIES) videoCache.delete(videoCache.keys().next().value)
}

export async function analyzeVideoUrl(rawUrl, options = {}) {
  const { voiceService, signal, allowLocalUrls = false, skipCache = false } = options
  if (isDisallowedHost(rawUrl, allowLocalUrls)) {
    return {
      url: rawUrl,
      platform: '视频',
      title: '',
      transcript: '',
      keyframes: [],
      warning: '出于安全限制，不直接抓取内网/本机地址。',
    }
  }

  const cacheKey = rawUrl.trim()
  if (!skipCache) {
    const hit = videoCache.get(cacheKey)
    if (hit && hit.expiresAt > Date.now()) return hit.result
    if (inFlightReads.has(cacheKey)) return awaitWithSignal(inFlightReads.get(cacheKey), signal)
  }

  // Run shared background job with an independent signal so cancelling one AI never aborts another AI waiting on the same video
  const sharedSignal = undefined
  const workPromise = (async () => {
    const workDir = join(tmpdir(), `xingyu-video-${randomUUID().slice(0, 10)}`)
    await mkdir(workDir, { recursive: true })
    try {
      const resolvedUrl = await expandShortUrl(rawUrl, sharedSignal)
      if (isDisallowedHost(resolvedUrl, allowLocalUrls)) {
        return { url: rawUrl, platform: detectPlatform(rawUrl), title: '', transcript: '', keyframes: [], warning: '短链跳转到受限地址，已跳过。' }
      }
      const tools = await detectVideoTools()
      let info = {
        url: rawUrl,
        resolvedUrl,
        platform: detectPlatform(resolvedUrl),
        title: '',
        author: '',
        durationSec: 0,
        description: '',
        chapters: '',
        thumbnailUrl: '',
        transcript: '',
        method: '',
        keyframes: [],
        warning: '',
      }

      const isDirectStream = VIDEO_FILE_EXTS.has(extname(new URL(resolvedUrl).pathname).toLowerCase())

      // Stage 1: Fast native API / page caption extractors
      if (!isDirectStream) {
        if (info.platform === 'Bilibili') {
          info = mergeVideoInfo(info, await tryNativeBilibili(resolvedUrl, sharedSignal))
        } else if (info.platform === 'YouTube') {
          info = mergeVideoInfo(info, await tryNativeYouTube(resolvedUrl, sharedSignal))
        }
      }

      // Stage 2: yt-dlp metadata + subtitle extraction (if transcript or title still missing)
      if (!isDirectStream && !info.transcript && tools.ytdlp) {
        try {
          const ytdlpInfo = await tryYtDlpMetadataAndSubs(resolvedUrl, tools, workDir, sharedSignal)
          info = mergeVideoInfo(info, ytdlpInfo)
        } catch (err) {
          console.warn(`[video-reader] yt-dlp meta/subs failed for ${resolvedUrl}: ${err?.message || err}`)
        }
      }

      // Stage 3: Audio download + local sherpa-onnx ASR transcription (if no transcript yet)
      if (!info.transcript && tools.ffmpeg && voiceService?.transcribe) {
        try {
          if (isDirectStream) {
            const transcript = await transcribeMediaFileWithFfmpegAndAsr(resolvedUrl, tools, workDir, voiceService, sharedSignal)
            if (transcript) {
              info.transcript = transcript
              info.method = info.method ? `${info.method} + 本地语音转写(ASR)` : '直链音频 + 本地语音转写(ASR)'
            }
            const frames = await extractKeyframesWithFfmpeg(resolvedUrl, tools, workDir, sharedSignal)
            if (frames.length) info.keyframes = frames
          } else if (tools.ytdlp) {
            const audioPath = await downloadAudioWithYtDlp(resolvedUrl, tools, workDir, sharedSignal)
            if (audioPath) {
              const transcript = await transcribeMediaFileWithFfmpegAndAsr(audioPath, tools, workDir, voiceService, sharedSignal)
              if (transcript) {
                info.transcript = transcript
                info.method = info.method ? `${info.method} + 本地语音转写(ASR)` : 'yt-dlp 音轨 + 本地语音转写(ASR)'
              }
            }
          }
        } catch (err) {
          console.warn(`[video-reader] ASR fallback failed for ${resolvedUrl}: ${err?.message || err}`)
        }
      }

      // Stage 4: Generic HTML metadata fallback if still completely empty
      if (!info.title && !info.transcript && !isDirectStream) {
        info = mergeVideoInfo(info, await tryGenericPageMetadata(resolvedUrl, sharedSignal))
      }

      // Attach cover thumbnail for multimodal agents if no keyframes were extracted
      if (!info.keyframes.length && info.thumbnailUrl) {
        const thumb = await fetchThumbnailImage(info.thumbnailUrl, sharedSignal)
        if (thumb) info.keyframes = [thumb]
      }

      if (!info.transcript) {
        if (!tools.ytdlp && !isDirectStream) {
          info.warning = '未获取到视频字幕，且主机未检测到 yt-dlp 无法下载音轨转写（仅获取到公开元信息）。'
        } else if (!tools.ffmpeg || !voiceService?.transcribe) {
          info.warning = '该视频无公开字幕，且本机语音转写或 ffmpeg 暂不可用（仅获取到公开元信息）。'
        } else {
          info.warning = '未能拉取该视频的字幕或音轨（可能受平台登录/防盗链/地区限制，或视频无语音内容），已提供可获取的元信息。'
        }
      }

      if (info.title || info.transcript || info.description) {
        rememberVideoCache(cacheKey, info)
      }
      return info
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
    }
  })()

  inFlightReads.set(cacheKey, workPromise)
  workPromise.finally(() => {
    if (inFlightReads.get(cacheKey) === workPromise) inFlightReads.delete(cacheKey)
  })
  return awaitWithSignal(workPromise, signal)
}

export async function analyzeUploadedVideoFile(file, options = {}) {
  const { voiceService, signal } = options
  const buf = Buffer.isBuffer(file?.buffer) ? file.buffer : null
  if (!buf || !buf.length) return null
  const hash = createHash('sha256').update(buf).digest('hex').slice(0, 16)
  const cacheKey = `file:${hash}`
  const hit = videoCache.get(cacheKey)
  if (hit && hit.expiresAt > Date.now()) return hit.result
  if (inFlightReads.has(cacheKey)) return awaitWithSignal(inFlightReads.get(cacheKey), signal)

  const workPromise = (async () => {
    const tools = await detectVideoTools()
    const workDir = join(tmpdir(), `xingyu-vidfile-${randomUUID().slice(0, 10)}`)
    await mkdir(workDir, { recursive: true })
    try {
      const ext = extname(file.fileName || '') || '.mp4'
      const localPath = join(workDir, `upload${ext}`)
      await writeFile(localPath, buf)
      const [transcript, keyframes] = await Promise.all([
        transcribeMediaFileWithFfmpegAndAsr(localPath, tools, workDir, voiceService, undefined).catch(() => ''),
        extractKeyframesWithFfmpeg(localPath, tools, workDir, undefined).catch(() => []),
      ])
      const result = {
        url: '',
        platform: '用户上传视频',
        title: file.fileName || '上传的视频',
        author: '',
        durationSec: 0,
        description: '',
        chapters: '',
        transcript,
        keyframes,
        method: [transcript ? '本地语音转写(ASR)' : '', keyframes.length ? `提取 ${keyframes.length} 张关键帧` : ''].filter(Boolean).join(' + ') || '视频文件',
        warning: (!transcript && !keyframes.length) ? '未能从该视频提取语音或画面帧（请确认主机已安装 ffmpeg 与本地语音模型）。' : '',
      }
      rememberVideoCache(cacheKey, result)
      return result
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
    }
  })()

  inFlightReads.set(cacheKey, workPromise)
  workPromise.finally(() => {
    if (inFlightReads.get(cacheKey) === workPromise) inFlightReads.delete(cacheKey)
  })
  return awaitWithSignal(workPromise, signal)
}

export async function analyzeMessageVideos({ texts = [], files = [], voiceService, signal, allowLocalUrls = false } = {}) {
  const combinedText = (Array.isArray(texts) ? texts : [texts]).filter(Boolean).join('\n')
  const urls = extractVideoUrls(combinedText)
  const videoFiles = (Array.isArray(files) ? files : []).filter(f => isVideoFile(f?.fileName || f?.name, f?.mimeType)).slice(0, MAX_VIDEOS_PER_MESSAGE)
  if (!urls.length && !videoFiles.length) return []

  const results = []
  for (const url of urls) {
    if (signal?.aborted) break
    try {
      results.push(await analyzeVideoUrl(url, { voiceService, signal, allowLocalUrls }))
    } catch (err) {
      results.push({
        url,
        platform: detectPlatform(url),
        title: '',
        transcript: '',
        keyframes: [],
        warning: `解析视频链接失败：${err?.message || err}`,
      })
    }
  }
  for (const vf of videoFiles) {
    if (signal?.aborted) break
    try {
      const parsed = await analyzeUploadedVideoFile(vf, { voiceService, signal })
      if (parsed) results.push(parsed)
    } catch (err) {
      results.push({
        url: '',
        platform: '用户上传视频',
        title: vf.fileName || '视频文件',
        transcript: '',
        keyframes: [],
        warning: `解析上传视频失败：${err?.message || err}`,
      })
    }
  }
  return results
}

export function buildVideosPromptSection(videoResults = []) {
  if (!Array.isArray(videoResults) || !videoResults.length) return ''
  const blocks = []
  videoResults.forEach((v, idx) => {
    const meta = []
    if (v.platform) meta.push(`平台：${v.platform}`)
    if (v.author) meta.push(`作者：${v.author}`)
    if (v.durationSec > 0) meta.push(`时长：${formatTimestamp(v.durationSec)}`)
    if (v.method) meta.push(`解析方式：${v.method}`)
    const lines = [`${idx + 1}. ${v.title ? `《${v.title}》` : (v.url || '视频内容')}`]
    if (meta.length) lines.push(`   - ${meta.join(' | ')}`)
    if (v.url) lines.push(`   - 链接：${v.url}`)
    if (v.description) {
      const desc = v.description.length > 1500 ? `${v.description.slice(0, 1500)}…` : v.description
      lines.push(`   - 简介：${desc}`)
    }
    if (v.chapters) {
      lines.push(`   - 章节：\n${v.chapters.split('\n').map(l => `     ${l}`).join('\n')}`)
    }
    if (v.transcript) {
      const full = v.transcript
      const trimmed = full.length > MAX_TRANSCRIPT_CHARS
        ? `${full.slice(0, MAX_TRANSCRIPT_CHARS)}\n…[视频文字稿较长，已截断，原文共 ${full.length} 字符]`
        : full
      lines.push(`   - 视频字幕/语音全文：\n\`\`\`\n${trimmed}\n\`\`\``)
    }
    if (v.keyframes?.length) {
      lines.push(`   - 视觉画面：已附带 ${v.keyframes.length} 张视频关键帧/封面图，可结合画面一起分析。`)
    }
    if (v.warning) {
      lines.push(`   - 提示：${v.warning}（如果你自身具备联网、Skill/工具或原生视频读取能力，可直接查看原链接补充信息）`)
    }
    blocks.push(lines.join('\n'))
  })
  return `\n\n【系统已自动预解析用户提供的视频内容（所有 Agent 均可直接阅读；若你自身具备原生视频读取、联网搜索或 Skill/工具能力，也可直接结合原链接或本地视频文件进一步分析，请勿编造未提及的内容）】\n${blocks.join('\n\n')}`
}
