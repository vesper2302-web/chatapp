#!/usr/bin/env node
/**
 * Xingyu Live Co-op MCP Server (stdio JSON-RPC 2.0, zero external dependencies).
 * Lets long-running CLI agents (e.g. Gemini playing Teamfight Tactics via cua-driver)
 * send real-time progress bubbles to Xingyu chat AND read new mid-game user commands
 * without terminating or restarting their active game session.
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import https from 'node:https'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const LIVE_URL = (process.env.XINGYU_LIVE_URL || 'http://127.0.0.1:19330').replace(/\/+$/, '')
const TOKEN_FILE = process.env.XINGYU_LIVE_TOKEN_FILE || ''
const DIRECT_TOKEN = process.env.XINGYU_LIVE_TOKEN || ''
const PLAYBOOK_PATH = process.env.XINGYU_TFT_PLAYBOOK_PATH || fileURLToPath(new URL('./tft-playbook.md', import.meta.url))
const LCU_OVERRIDE_URL = (process.env.XINGYU_LCU_URL || '').replace(/\/+$/, '')
const LCU_OVERRIDE_TOKEN = process.env.XINGYU_LCU_TOKEN || ''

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
    description: '【秒接对局神器】点击《英雄联盟》/《云顶之弈》「寻找对局」后立刻调用本工具！本地每 200ms 轮询 LCU 接口，在「找到对局/接受」弹窗出现的 0.25 秒内自动秒点接受（若其他玩家拒绝则继续自动等待下一波），彻底解决截屏识别过慢导致超时错过对局的问题。',
    inputSchema: {
      type: 'object',
      properties: {
        timeoutSec: { type: 'number', description: '最长等待秒数，默认 180 秒（上限 600 秒）' },
        pollMs: { type: 'number', description: '本地轮询间隔毫秒数，默认 200ms（100-1000）' },
      },
    },
  },
  {
    name: 'xingyu_get_tft_playbook',
    description: '读取内置的《云顶之弈》完整入门到精通实战知识库（已提炼自 B 站高分教学与当前实时版本强势阵容、经济利息、海克斯、装备、站位及 AI 极速热键 SOP）。开始打云顶之弈前建议调用一次温习要点。',
    inputSchema: {
      type: 'object',
      properties: {
        section: { type: 'string', description: '可选筛选关键词（如 经济 / 海克斯 / 装备 / 站位 / 阵容 / 热键），留空返回完整手册' },
      },
    },
  },
]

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
    const req = https.request({
      hostname: creds.host || '127.0.0.1',
      port: creds.port,
      path,
      method,
      rejectUnauthorized: false,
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

async function waitAndAcceptMatch({ timeoutSec = 180, pollMs = 200 } = {}) {
  const capTimeout = Math.max(5, Math.min(600, Number(timeoutSec) || 180))
  const stepMs = Math.max(100, Math.min(1000, Number(pollMs) || 200))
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
  let lastPhase = ''

  while (Date.now() < deadline) {
    try {
      const rc = await lcuRequest(creds, 'GET', '/lol-matchmaking/v1/ready-check')
      if (rc.status === 200 && rc.data && rc.data.state === 'InProgress') {
        if (rc.data.playerResponse === 'None') {
          const t0 = Date.now()
          const acc = await lcuRequest(creds, 'POST', '/lol-matchmaking/v1/ready-check/accept')
          lastAcceptLatencyMs = Date.now() - t0
          if (acc.status >= 200 && acc.status < 300) {
            acceptedCount++
          }
        }
      }
      const pf = await lcuRequest(creds, 'GET', '/lol-gameflow/v1/gameflow-phase')
      const phase = typeof pf.data === 'string' ? pf.data : ''
      if (phase) lastPhase = phase
      if (phase === 'ChampSelect' || phase === 'GameStart' || phase === 'InProgress') {
        return {
          ok: true,
          accepted: acceptedCount > 0 || phase === 'InProgress' || phase === 'GameStart',
          acceptedCount,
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
        })
        const msg = res.ok
          ? `✅ 已毫秒级秒接对局（接受耗时 ${res.acceptLatencyMs}ms，累计接受 ${res.acceptedCount} 次，当前阶段：${res.phase}）。`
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
        const raw = existsSync(PLAYBOOK_PATH) ? readFileSync(PLAYBOOK_PATH, 'utf8') : '暂无内置云顶之弈攻略手册。'
        const section = String(args.section || '').trim()
        let out = raw
        if (section) {
          const blocks = raw.split(/\n(?=##\s+)/)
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
