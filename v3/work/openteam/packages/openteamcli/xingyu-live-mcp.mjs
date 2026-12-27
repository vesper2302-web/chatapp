#!/usr/bin/env node
/**
 * Xingyu Live Co-op MCP Server (stdio JSON-RPC 2.0, zero external dependencies).
 * Lets long-running CLI agents (e.g. Gemini playing Teamfight Tactics via cua-driver)
 * send real-time progress bubbles to Xingyu chat AND read new mid-game user commands
 * without terminating or restarting their active game session.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const LIVE_URL = (process.env.XINGYU_LIVE_URL || 'http://127.0.0.1:19330').replace(/\/+$/, '')
const TOKEN_FILE = process.env.XINGYU_LIVE_TOKEN_FILE || ''
const DIRECT_TOKEN = process.env.XINGYU_LIVE_TOKEN || ''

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
]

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
