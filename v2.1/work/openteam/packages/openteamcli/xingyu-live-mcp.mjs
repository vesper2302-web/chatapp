#!/usr/bin/env node
/**
 * Xingyu Live Co-op MCP Server (stdio JSON-RPC 2.0, zero external dependencies).
 * Lets long-running CLI agents (e.g. Gemini playing Teamfight Tactics via cua-driver)
 * send real-time progress bubbles to Xingyu chat AND read new mid-game user commands
 * without terminating or restarting their active game session.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const LIVE_URL = (process.env.XINGYU_LIVE_URL || 'http://127.0.0.1:19330').replace(/\/+$/, '')
const TOKEN_FILE = process.env.XINGYU_LIVE_TOKEN_FILE || ''
const DIRECT_TOKEN = process.env.XINGYU_LIVE_TOKEN || ''
const PLAYBOOK_PATH = process.env.XINGYU_TFT_PLAYBOOK_PATH || fileURLToPath(new URL('./tft-playbook.md', import.meta.url))
const MEMORY_DIR = process.env.XINGYU_TFT_MEMORY_DIR || join(dirname(PLAYBOOK_PATH), '../../../../data/tft-memory')
const LCU_OVERRIDE_URL = (process.env.XINGYU_LCU_URL || '').replace(/\/+$/, '')
const LCU_OVERRIDE_TOKEN = process.env.XINGYU_LCU_TOKEN || ''
const MAX_LESSONS = 40

function readToken() {
  if (DIRECT_TOKEN) return DIRECT_TOKEN.trim()
  if (TOKEN_FILE && existsSync(TOKEN_FILE)) {
    try { return readFileSync(TOKEN_FILE, 'utf8').trim() } catch {}
  }
  return ''
}

async function callGateway(path, body = {}) {
  const token = readToken()
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const resp = await fetch(`${LIVE_URL}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
  const text = await resp.text()
  let data = {}
  try { data = JSON.parse(text) } catch { data = { raw: text } }
  if (!resp.ok) {
    throw new Error(data?.error?.message || data?.error || `HTTP ${resp.status}`)
  }
  return data
}

const TOOLS = [
  {
    name: 'xingyu_post_update',
    description: '在执行长任务（如打云顶之弈、连续桌面操控）的过程中，立刻向当前星语聊天窗口发送一条实时播报气泡（不会结束或中断你的当前回合）。建议每回合或关键节点（选秀/海克斯/追三/换阵/血量变化）发送 1-2 句简短战报。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要实时发给用户的简短播报内容（中文，1-3句话）' },
        chatId: { type: 'string', description: '可选，留空自动发送到当前活跃会话' },
        roleId: { type: 'string', description: '可选，留空自动使用当前发言角色' },
      },
      required: ['text'],
    },
  },
  {
    name: 'xingyu_check_user_messages',
    description: '检查用户在你执行长任务/打游戏期间刚发到星语里的新指挥消息（如「存利息」「D牌找三星」「把装备给前排」「换阵容」），调用后自动返回并标记已读。建议每回合操作前调用一次，及时响应用户实时指令。',
    inputSchema: {
      type: 'object',
      properties: {
        chatId: { type: 'string', description: '可选，留空自动检查当前活跃会话' },
        roleId: { type: 'string', description: '可选，留空自动检查当前活跃角色' },
      },
    },
  },
  {
    name: 'xingyu_wait_and_accept_match',
    description: '【自然延迟自动接局】点击《英雄联盟》/《云顶之弈》「寻找对局」后立刻调用本工具！本地轮询 LCU 接口，检测到「找到对局/接受」弹窗出现后，自然等待 1.2–2.2 秒（随机模拟真人反应，绝不瞬间秒接）再自动接受；若其他玩家拒绝则继续自动等待下一波，既不漏接又自然。',
    inputSchema: {
      type: 'object',
      properties: {
        timeoutSec: { type: 'number', description: '最长等待秒数，默认 180 秒（上限 600 秒）' },
        pollMs: { type: 'number', description: '本地轮询间隔毫秒数，默认 200ms（100-1000）' },
        acceptDelayMinMs: { type: 'number', description: '弹窗出现后最少等待毫秒数，默认 1200ms（约 1.2 秒，防秒接）' },
        acceptDelayMaxMs: { type: 'number', description: '弹窗出现后最多等待毫秒数，默认 2200ms（约 2.2 秒，在 min~max 间随机等待）' },
      },
    },
  },
  {
    name: 'xingyu_get_tft_playbook',
    description: '读取内置的《云顶之弈》完整实战知识库——自动置顶汇总你的历史战绩统计、过往每局沉淀下来的「实战自进化经验与防失误补丁」，并附带 B 站高分教学与实时版本攻略手册。每局开打前必须先调用一次，确保不犯历史老错！',
    inputSchema: {
      type: 'object',
      properties: {
        section: { type: 'string', description: '可选筛选关键词（如 经验 / 经济 / 海克斯 / 装备 / 站位 / 阵容 / 热键），留空返回完整手册+自进化经验' },
      },
    },
  },
  {
    name: 'xingyu_record_tft_review',
    description: '【赛后复盘与自我进化引擎】每局《云顶之弈》结算退出后必须调用！结构化归档本局名次、阵容、海克斯、高光、翻车失误与用户反馈，并自动将提炼出的可复用操控/运营优化规则去重沉淀进永久经验库，自动更新生涯平均名次与吃分率统计。',
    inputSchema: {
      type: 'object',
      properties: {
        placement: { type: 'number', description: '本局最终名次（1-8）' },
        finalStage: { type: 'string', description: '结算阶段，例如 4-3 / 5-5 / 6-2' },
        compName: { type: 'string', description: '本局最终阵容名称，例如 4重装五费九五 / 编舞师铁男' },
        augments: { type: 'array', items: { type: 'string' }, description: '本局选择的海克斯列表' },
        keyCarries: { type: 'array', items: { type: 'string' }, description: '核心主C/主坦及装备' },
        whatWorked: { type: 'array', items: { type: 'string' }, description: '本局做得好的亮点' },
        mistakes: { type: 'array', items: { type: 'string' }, description: '本局失误、翻车点或操作问题' },
        optimizations: {
          type: 'array',
          description: '提炼出的永久可复用优化规则（每条可以是字符串，或 { category: "operation"|"strategy"|"user_preference", rule: "..." }）',
          items: {
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  category: { type: 'string', enum: ['operation', 'strategy', 'user_preference'] },
                  rule: { type: 'string' },
                },
                required: ['rule'],
              },
            ],
          },
        },
        userFeedback: { type: 'string', description: '用户本局中途或赛后给出的建议/吐槽' },
      },
      required: ['placement', 'compName'],
    },
  },
  {
    name: 'xingyu_manage_tft_lessons',
    description: '查看、补充或精炼《云顶之弈》永久实战经验库与历史战绩（支持 list 查看生涯战绩与全部规则、add 追加新规则或用户偏好、prune 按 ID/关键词删除过时规则、fetch_lcu_result 尝试拉取 LCU 刚结束对局的结算数据）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'prune', 'fetch_lcu_result'], description: '操作类型' },
        category: { type: 'string', enum: ['operation', 'strategy', 'user_preference'], description: 'add 时的分类' },
        rule: { type: 'string', description: 'add 时的规则内容' },
        lessonId: { type: 'string', description: 'prune 时要删除的规则 ID' },
        keyword: { type: 'string', description: 'prune 时按关键词匹配删除' },
        limit: { type: 'number', description: 'list 时返回最近几场战绩，默认 10' },
      },
      required: ['action'],
    },
  },
]

function ensureMemoryDir() {
  mkdirSync(MEMORY_DIR, { recursive: true })
  return {
    matchesPath: join(MEMORY_DIR, 'matches.jsonl'),
    lessonsPath: join(MEMORY_DIR, 'lessons.json'),
  }
}

function loadMatchHistory() {
  const { matchesPath } = ensureMemoryDir()
  if (!existsSync(matchesPath)) return []
  try {
    return readFileSync(matchesPath, 'utf8')
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean)
      .map(l => { try { return JSON.parse(l) } catch { return null } })
      .filter(Boolean)
  } catch {
    return []
  }
}

function computeCareerStats(matches) {
  const valid = matches.filter(m => Number.isFinite(Number(m.placement)) && Number(m.placement) >= 1 && Number(m.placement) <= 8)
  const totalGames = valid.length
  if (!totalGames) {
    return { totalGames: 0, avgPlacement: null, top4Count: 0, top4Rate: 0, winCount: 0, winRate: 0, recentPlacements: [] }
  }
  const sum = valid.reduce((acc, m) => acc + Number(m.placement), 0)
  const top4Count = valid.filter(m => Number(m.placement) <= 4).length
  const winCount = valid.filter(m => Number(m.placement) === 1).length
  return {
    totalGames,
    avgPlacement: Number((sum / totalGames).toFixed(2)),
    top4Count,
    top4Rate: Math.round((top4Count / totalGames) * 100),
    winCount,
    winRate: Math.round((winCount / totalGames) * 100),
    recentPlacements: valid.slice(-5).map(m => Number(m.placement)),
  }
}

function loadLessons() {
  const { lessonsPath } = ensureMemoryDir()
  if (!existsSync(lessonsPath)) return []
  try {
    const parsed = JSON.parse(readFileSync(lessonsPath, 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveLessons(lessons) {
  const { lessonsPath } = ensureMemoryDir()
  const trimmed = lessons.slice(-MAX_LESSONS)
  writeFileSync(lessonsPath, JSON.stringify(trimmed, null, 2), 'utf8')
  return trimmed
}

function inferLessonCategory(ruleText = '') {
  const t = String(ruleText || '')
  if (/拖|悬停|点击|热键|坐标|截屏|卡点|倒计时|秒接|鼠标|按键|装备栏|备战席/.test(t)) return 'operation'
  if (/用户|Qian|偏好|喜欢|要求|播报|指挥/.test(t)) return 'user_preference'
  return 'strategy'
}

function normalizeRuleKey(text = '') {
  return String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 64)
}

function mergeLessons(existing, incoming, sourceMatch = '') {
  const list = [...existing]
  let added = 0
  let reinforced = 0
  const now = Date.now()
  for (const raw of (incoming || [])) {
    const ruleText = typeof raw === 'string' ? raw.trim() : String(raw?.rule || '').trim()
    if (!ruleText) continue
    const cat = (typeof raw === 'object' && ['operation', 'strategy', 'user_preference'].includes(raw.category))
      ? raw.category
      : inferLessonCategory(ruleText)
    const key = normalizeRuleKey(ruleText)
    const dup = list.find(it => normalizeRuleKey(it.rule) === key || (key.length >= 10 && normalizeRuleKey(it.rule).includes(key)))
    if (dup) {
      dup.hits = (Number(dup.hits) || 1) + 1
      dup.updatedAt = now
      if (ruleText.length > dup.rule.length) dup.rule = ruleText
      reinforced++
    } else {
      list.push({
        id: `lsn-${randomUUID().slice(0, 8)}`,
        category: cat,
        rule: ruleText.slice(0, 320),
        sourceMatch: sourceMatch || '',
        hits: 1,
        createdAt: now,
        updatedAt: now,
      })
      added++
    }
  }
  const saved = saveLessons(list)
  return { lessons: saved, added, reinforced }
}

function formatEvolutionHeader() {
  const matches = loadMatchHistory()
  const stats = computeCareerStats(matches)
  const lessons = loadLessons()
  if (!matches.length && !lessons.length) return ''
  const lines = ['## 🧬 实战自进化经验库与生涯战绩（置顶优先遵守！）']
  if (stats.totalGames > 0) {
    lines.push(`- **生涯统计**：共复盘 **${stats.totalGames}** 局 · 平均名次 **#${stats.avgPlacement}** · 前四吃分率 **${stats.top4Rate}%** · 吃鸡率 **${stats.winRate}%** · 近 5 场名次：` + stats.recentPlacements.map(p => `#${p}`).join(' → '))
    const latest = matches.at(-1)
    if (latest) {
      lines.push(`- **上一局复盘**：第 ${latest.placement} 名（${latest.finalStage || '?'} · ${latest.compName || '未命名阵容'}）${latest.mistakes?.length ? '｜主要教训：' + latest.mistakes.slice(0, 2).join('；') : ''}`)
    }
  }
  const groups = [
    ['operation', '🛠️ 键鼠操控与防失误补丁'],
    ['strategy', '🧠 运营与阵容实战心得'],
    ['user_preference', '👤 Qian 专属偏好与指挥习惯'],
  ]
  for (const [cat, title] of groups) {
    const items = lessons.filter(l => l.category === cat)
    if (!items.length) continue
    lines.push(`\n### ${title}`)
    for (const it of items) {
      const freq = it.hits > 1 ? ` *(重复验证 ×${it.hits})*` : ''
      lines.push(`- [${it.id}] ${it.rule}${freq}`)
    }
  }
  return lines.join('\n') + '\n\n---\n\n'
}

function recordTftReview(args = {}) {
  const placement = Math.max(1, Math.min(8, Math.round(Number(args.placement) || 8)))
  const { matchesPath } = ensureMemoryDir()
  const existingMatches = loadMatchHistory()
  const matchNumber = existingMatches.length + 1
  const cleanArr = v => Array.isArray(v) ? v.map(x => String(x || '').trim()).filter(Boolean).slice(0, 12) : []
  const record = {
    id: `tft-${randomUUID().slice(0, 8)}`,
    matchNumber,
    recordedAt: new Date().toISOString(),
    placement,
    finalStage: String(args.finalStage || '').trim().slice(0, 24),
    compName: String(args.compName || '未知阵容').trim().slice(0, 80),
    augments: cleanArr(args.augments),
    keyCarries: cleanArr(args.keyCarries),
    whatWorked: cleanArr(args.whatWorked),
    mistakes: cleanArr(args.mistakes),
    userFeedback: String(args.userFeedback || '').trim().slice(0, 500),
    optimizations: Array.isArray(args.optimizations) ? args.optimizations.slice(0, 10) : [],
  }
  appendFileSync(matchesPath, JSON.stringify(record) + '\n', 'utf8')
  const allMatches = [...existingMatches, record]
  const stats = computeCareerStats(allMatches)
  const merged = mergeLessons(loadLessons(), record.optimizations, `#${matchNumber} (${record.compName} 第${placement}名)`)
  return {
    ok: true,
    matchNumber,
    record,
    stats,
    lessonsAdded: merged.added,
    lessonsReinforced: merged.reinforced,
    totalLessons: merged.lessons.length,
  }
}

async function fetchLcuEndOfGameSnapshot() {
  const creds = await discoverLcuCredentials()
  if (!creds) return { ok: false, reason: 'lcu_not_found' }
  try {
    const eog = await lcuRequest(creds, 'GET', '/lol-end-of-game/v1/eog-stats-block')
    if (eog.status === 200 && eog.data && typeof eog.data === 'object') {
      return {
        ok: true,
        source: 'eog-stats-block',
        gameId: eog.data.gameId || null,
        gameLengthSec: eog.data.gameLength || 0,
        queueType: eog.data.queueType || '',
        localPlayer: eog.data.localPlayer ? {
          summonerName: eog.data.localPlayer.summonerName || '',
          stats: eog.data.localPlayer.stats || {},
        } : null,
      }
    }
    const phase = await lcuRequest(creds, 'GET', '/lol-gameflow/v1/gameflow-phase')
    return { ok: false, reason: 'no_eog_block', phase: phase.data || '' }
  } catch (err) {
    return { ok: false, reason: String(err?.message || err) }
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function discoverLcuCredentials() {
  if (LCU_OVERRIDE_URL) {
    const u = new URL(LCU_OVERRIDE_URL)
    return {
      protocol: u.protocol.replace(':', ''),
      host: u.hostname,
      port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)),
      password: LCU_OVERRIDE_TOKEN,
      source: 'env',
    }
  }
  // 1. Try common lockfile locations (and Tencent LOL registry path on Windows)
  const lockCandidates = [
    'C:\\WeGameApps\\rail_apps\\英雄联盟(26)\\LeagueClient\\lockfile',
    'C:\\WeGameApps\\英雄联盟\\LeagueClient\\lockfile',
    'D:\\WeGameApps\\英雄联盟\\LeagueClient\\lockfile',
    'C:\\Riot Games\\League of Legends\\lockfile',
  ]
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('reg', ['query', 'HKCU\\Software\\Tencent\\LOL', '/v', 'InstallPath'], { timeout: 2500, windowsHide: true })
      const m = stdout.match(/InstallPath\s+REG_\w+\s+(.+)/i)
      if (m?.[1]) {
        const base = m[1].trim()
        lockCandidates.unshift(`${base}\\LeagueClient\\lockfile`, `${base}\\lockfile`)
      }
    } catch {}
  }
  for (const lf of lockCandidates) {
    if (!existsSync(lf)) continue
    try {
      const raw = readFileSync(lf, 'utf8').trim()
      const parts = raw.split(':')
      if (parts.length >= 5 && Number(parts[2]) > 0 && parts[3]) {
        return { protocol: parts[4] || 'https', host: '127.0.0.1', port: Number(parts[2]), password: parts[3], source: 'lockfile' }
      }
    } catch {}
  }
  // 2. Windows Administrator fallback: inspect LeagueClientUx.exe command line for --app-port & --remoting-auth-token
  if (process.platform === 'win32') {
    try {
      const ps = "Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe'\" | Select-Object -First 1 -ExpandProperty CommandLine"
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 4000, windowsHide: true })
      const portMatch = stdout.match(/--app-port=(\d+)/i)
      const tokenMatch = stdout.match(/--remoting-auth-token=([^\s"']+)/i)
      if (portMatch?.[1] && tokenMatch?.[1]) {
        return { protocol: 'https', host: '127.0.0.1', port: Number(portMatch[1]), password: tokenMatch[1], source: 'process-cmdline' }
      }
    } catch {}
  }
  return null
}

function lcuRequest(creds, method, path) {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`riot:${creds.password || ''}`).toString('base64')
    const client = creds.protocol === 'http' ? http : https
    const req = client.request({
      hostname: creds.host || '127.0.0.1',
      port: creds.port,
      path,
      method,
      ...(creds.protocol === 'http' ? {} : { rejectUnauthorized: false }),
      timeout: 3000,
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
    }, res => {
      let body = ''
      res.on('data', c => { body += c })
      res.on('end', () => {
        let data = null
        try { data = body ? JSON.parse(body) : null } catch { data = body }
        resolve({ status: res.statusCode || 0, data })
      })
    })
    req.on('error', reject)
    req.on('timeout', () => { req.destroy(new Error('lcu_timeout')) })
    req.end()
  })
}

async function waitAndAcceptMatch({
  timeoutSec = 180,
  pollMs = 200,
  acceptDelayMinMs = 1200,
  acceptDelayMaxMs = 2200,
} = {}) {
  const capTimeout = Math.max(5, Math.min(600, Number(timeoutSec) || 180))
  const stepMs = Math.max(100, Math.min(1000, Number(pollMs) || 200))
  const minDelay = Math.max(0, Math.min(5000, Number.isFinite(Number(acceptDelayMinMs)) ? Number(acceptDelayMinMs) : 1200))
  const maxDelay = Math.max(minDelay, Math.min(6000, Number.isFinite(Number(acceptDelayMaxMs)) ? Number(acceptDelayMaxMs) : 2200))
  const creds = await discoverLcuCredentials()
  if (!creds) {
    return {
      ok: false,
      accepted: false,
      reason: 'lcu_not_found',
      hint: '未检测到运行中的 LeagueClientUx 本地接口（请确认《英雄联盟》客户端已启动且星语以管理员权限运行），请回退到 cua-driver 截屏点击接受。',
    }
  }
  const startedAt = Date.now()
  const deadline = startedAt + capTimeout * 1000
  let acceptedCount = 0
  let lastAcceptLatencyMs = 0
  let lastWaitedBeforeAcceptMs = 0
  let lastPhase = ''
  let readyCheckDetectedAt = 0
  let plannedDelayMs = 0

  while (Date.now() < deadline) {
    try {
      const rc = await lcuRequest(creds, 'GET', '/lol-matchmaking/v1/ready-check')
      if (rc.status === 200 && rc.data && rc.data.state === 'InProgress') {
        if (rc.data.playerResponse === 'None') {
          if (!readyCheckDetectedAt) {
            readyCheckDetectedAt = Date.now()
            const rawDelay = minDelay + Math.floor(Math.random() * (maxDelay - minDelay + 1))
            const lcuElapsedMs = Number.isFinite(Number(rc.data.timer)) ? Math.max(0, Number(rc.data.timer) * 1000) : 0
            plannedDelayMs = lcuElapsedMs >= 6000 ? Math.min(rawDelay, 600) : rawDelay
          }
          const waited = Date.now() - readyCheckDetectedAt
          if (waited >= plannedDelayMs) {
            const t0 = Date.now()
            const acc = await lcuRequest(creds, 'POST', '/lol-matchmaking/v1/ready-check/accept')
            lastAcceptLatencyMs = Date.now() - t0
            lastWaitedBeforeAcceptMs = waited
            readyCheckDetectedAt = 0
            plannedDelayMs = 0
            if (acc.status >= 200 && acc.status < 300) {
              acceptedCount++
            }
          }
        } else {
          readyCheckDetectedAt = 0
          plannedDelayMs = 0
        }
      } else {
        readyCheckDetectedAt = 0
        plannedDelayMs = 0
      }
      const pf = await lcuRequest(creds, 'GET', '/lol-gameflow/v1/gameflow-phase')
      const phase = typeof pf.data === 'string' ? pf.data : ''
      if (phase) lastPhase = phase
      if (phase === 'ChampSelect' || phase === 'GameStart' || phase === 'InProgress') {
        return {
          ok: true,
          accepted: acceptedCount > 0 || phase === 'InProgress' || phase === 'GameStart',
          acceptedCount,
          waitedBeforeAcceptMs: lastWaitedBeforeAcceptMs,
          acceptLatencyMs: lastAcceptLatencyMs,
          elapsedMs: Date.now() - startedAt,
          phase,
          source: creds.source,
        }
      }
      if (acceptedCount > 0 && phase && phase !== 'ReadyCheck' && phase !== 'Matchmaking') {
        return {
          ok: true,
          accepted: true,
          acceptedCount,
          waitedBeforeAcceptMs: lastWaitedBeforeAcceptMs,
          acceptLatencyMs: lastAcceptLatencyMs,
          elapsedMs: Date.now() - startedAt,
          phase,
          source: creds.source,
        }
      }
    } catch {}
    await sleep(stepMs)
  }
  return {
    ok: false,
    accepted: acceptedCount > 0,
    acceptedCount,
    waitedBeforeAcceptMs: lastWaitedBeforeAcceptMs,
    elapsedMs: Date.now() - startedAt,
    phase: lastPhase,
    reason: 'wait_timeout',
  }
}

function sendJson(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

async function handleRequest(msg) {
  if (!msg || typeof msg !== 'object') return
  const { id, method, params } = msg
  if (method === 'notifications/initialized' || method === 'initialized') return
  if (id === undefined || id === null) return

  try {
    if (method === 'initialize') {
      return sendJson({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'xingyu-live', version: '1.0.0' },
        },
      })
    }
    if (method === 'ping') {
      return sendJson({ jsonrpc: '2.0', id, result: {} })
    }
    if (method === 'tools/list') {
      return sendJson({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
    }
    if (method === 'tools/call') {
      const name = String(params?.name || '')
      const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      if (name === 'xingyu_post_update') {
        const text = String(args.text || '').trim()
        if (!text) throw new Error('text 不能为空')
        const res = await callGateway('/v1/live/update', {
          text,
          ...(args.chatId ? { chatId: String(args.chatId) } : {}),
          ...(args.roleId ? { roleId: String(args.roleId) } : {}),
        })
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: true, seq: res.message?.seq, messageId: res.message?.id }) }],
          },
        })
      }
      if (name === 'xingyu_check_user_messages') {
        const res = await callGateway('/v1/live/inbox', {
          ...(args.chatId ? { chatId: String(args.chatId) } : {}),
          ...(args.roleId ? { roleId: String(args.roleId) } : {}),
        })
        const summary = res.count > 0
          ? `收到 ${res.count} 条用户新指令：\n` + res.messages.map((m, i) => `${i + 1}. [seq=${m.seq}] ${m.text}`).join('\n')
          : '暂无新的用户中途指令。'
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: summary }],
            structuredContent: res,
          },
        })
      }
      if (name === 'xingyu_wait_and_accept_match') {
        const res = await waitAndAcceptMatch({
          timeoutSec: args.timeoutSec,
          pollMs: args.pollMs,
          acceptDelayMinMs: args.acceptDelayMinMs,
          acceptDelayMaxMs: args.acceptDelayMaxMs,
        })
        const waitSec = ((Number(res.waitedBeforeAcceptMs) || 0) / 1000).toFixed(2)
        const msg = res.ok
          ? `✅ 已自动接受对局（弹窗出现后自然等待 ${waitSec}s，接口耗时 ${res.acceptLatencyMs}ms，累计接受 ${res.acceptedCount} 次，当前阶段：${res.phase}）。`
          : `⚠️ 自动接局未完成（原因：${res.reason}，当前阶段：${res.phase || '未知'}）。${res.hint || ''}`
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: msg }],
            structuredContent: res,
          },
        })
      }
      if (name === 'xingyu_get_tft_playbook') {
        const evo = formatEvolutionHeader()
        const raw = existsSync(PLAYBOOK_PATH) ? readFileSync(PLAYBOOK_PATH, 'utf8') : '暂无内置云顶之弈攻略手册。'
        const combined = `${evo}${raw}`
        const section = String(args.section || '').trim()
        let out = combined
        if (section) {
          const blocks = combined.split(/\n(?=##\s+)/)
          const hits = blocks.filter(b => b.includes(section))
          if (hits.length) out = hits.join('\n\n')
        }
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: out }],
          },
        })
      }
      if (name === 'xingyu_record_tft_review') {
        const res = recordTftReview(args)
        const msg = `✅ 已完成第 ${res.matchNumber} 局赛后复盘归档（第 ${res.record.placement} 名 · ${res.record.compName}）。\n`
          + `📊 生涯统计：共 ${res.stats.totalGames} 局｜均名 #${res.stats.avgPlacement}｜前四率 ${res.stats.top4Rate}%｜吃鸡率 ${res.stats.winRate}%｜近 5 场：${res.stats.recentPlacements.map(p => `#${p}`).join(' → ')}\n`
          + `🧬 经验进化：新增 ${res.lessonsAdded} 条永久优化规则，强化 ${res.lessonsReinforced} 条已有规则（当前总计 ${res.totalLessons} 条）。`
        return sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: msg }],
            structuredContent: res,
          },
        })
      }
      if (name === 'xingyu_manage_tft_lessons') {
        const action = String(args.action || 'list')
        if (action === 'list') {
          const matches = loadMatchHistory()
          const stats = computeCareerStats(matches)
          const lessons = loadLessons()
          const cap = Math.max(1, Math.min(30, Number(args.limit) || 10))
          const recentMatches = matches.slice(-cap)
          const summary = formatEvolutionHeader() || '当前尚无复盘记录与自定义经验规则。'
          return sendJson({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: summary }],
              structuredContent: { ok: true, stats, totalLessons: lessons.length, lessons, recentMatches },
            },
          })
        }
        if (action === 'add') {
          const ruleText = String(args.rule || '').trim()
          if (!ruleText) throw new Error('rule 不能为空')
          const merged = mergeLessons(loadLessons(), [{ category: args.category, rule: ruleText }], 'manual')
          return sendJson({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `✅ 已写入经验库（新增 ${merged.added} / 强化 ${merged.reinforced}，总计 ${merged.lessons.length} 条）。` }],
              structuredContent: { ok: true, added: merged.added, reinforced: merged.reinforced, totalLessons: merged.lessons.length },
            },
          })
        }
        if (action === 'prune') {
          const lessons = loadLessons()
          const lid = String(args.lessonId || '').trim()
          const kw = String(args.keyword || '').trim().toLowerCase()
          const kept = lessons.filter(l => {
            if (lid && l.id === lid) return false
            if (kw && String(l.rule || '').toLowerCase().includes(kw)) return false
            return true
          })
          const removed = lessons.length - kept.length
          saveLessons(kept)
          return sendJson({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `🧹 已清理 ${removed} 条过期/重复规则，剩余 ${kept.length} 条。` }],
              structuredContent: { ok: true, removed, remaining: kept.length },
            },
          })
        }
        if (action === 'fetch_lcu_result') {
          const snap = await fetchLcuEndOfGameSnapshot()
          return sendJson({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: snap.ok ? `已拉取 LCU 结算数据（gameId=${snap.gameId}）` : `暂未获取到 LCU 结算面板（${snap.reason}），请直接依据本局观战记录调用 xingyu_record_tft_review。` }],
              structuredContent: snap,
            },
          })
        }
        throw new Error(`Unsupported action: ${action}`)
      }
      throw new Error(`Unknown tool: ${name}`)
    }
    sendJson({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
  } catch (err) {
    if (method === 'tools/call') {
      sendJson({
        jsonrpc: '2.0',
        id,
        result: { isError: true, content: [{ type: 'text', text: `调用失败: ${err?.message || err}` }] },
      })
    } else {
      sendJson({ jsonrpc: '2.0', id, error: { code: -32000, message: String(err?.message || err) } })
    }
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', line => {
  const trimmed = line.trim()
  if (!trimmed) return
  try {
    const parsed = JSON.parse(trimmed)
    void handleRequest(parsed)
  } catch {}
})
