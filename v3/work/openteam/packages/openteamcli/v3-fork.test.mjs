import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

const tmpDirs = []
const cleanups = []

function makeTmpDir(prefix = 'xingyu-v3-fork-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

async function apiReq(port, token, path, opts = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...opts,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    },
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text }
}

afterEach(async () => {
  while (cleanups.length) {
    try { await cleanups.pop()() } catch {}
  }
  while (tmpDirs.length) {
    try { rmSync(tmpDirs.pop(), { recursive: true, force: true }) } catch {}
  }
})

describe('Xingyu v3.7 Conversation Forking end-to-end', () => {
  it('forks mid-conversation with exact prefix, preserves roles & attachments, isolates subsequent history, and persists across SQLite restart', async () => {
    const dir = makeTmpDir()
    const dbPath = join(dir, 'xingyu-fork.db')
    const token = 'fork-secret-tok'
    const seenPrompts = []

    const startGw = async () => createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      runLocalCli: async ({ prompt }) => {
        seenPrompts.push(prompt)
        return {
          text: `收到上下文（第 ${seenPrompts.length} 轮）`,
          provider: 'mock-cli',
          model: 'mock-v3',
        }
      },
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })

    const gw1 = await startGw()
    cleanups.push(() => gw1.close())

    // 1. Create source chat & customize first role persona
    const created = await apiReq(gw1.port, token, '/v1/chats', {
      method: 'POST',
      body: JSON.stringify({ name: '产品方案评审' }),
    })
    expect(created.status).toBe(201)
    const srcChatId = created.json.id
    const srcDetail = await apiReq(gw1.port, token, `/v1/chats/${srcChatId}`)
    const srcRoleId = srcDetail.json.roles[0].id
    await apiReq(gw1.port, token, `/v1/chats/${srcChatId}/roles/${srcRoleId}`, {
      method: 'PATCH',
      body: JSON.stringify({ backendMode: 'cli', cliCommand: 'codex', systemPrompt: '你是资深架构师，只给干货结论。' }),
    })

    // 2. Send Turn 1 with a file attachment
    const filePayload = Buffer.from('# Spec v1\n关键约束：延迟低于 50ms').toString('base64')
    const turn1 = await apiReq(gw1.port, token, `/v1/chats/${srcChatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        clientMessageId: 'f-u1',
        text: '方案基底：坚持本地 SQLite 优先',
        targetRoleIds: [srcRoleId],
        files: [{ name: 'spec.md', mimeType: 'text/markdown', dataBase64: filePayload }],
      }),
    })
    expect(turn1.status).toBe(202)
    for (let i = 0; i < 40 && seenPrompts.length < 1; i++) await new Promise(r => setTimeout(r, 60))
    let srcMsgs = (await apiReq(gw1.port, token, `/v1/chats/${srcChatId}/messages?afterSeq=0&limit=50`)).json.messages
    const reply1 = srcMsgs.find(m => m.type === 'assistant' && m.status === 'received')
    expect(reply1).toBeTruthy()

    // 3. Send Turn 2 (later branch we do NOT want in the fork)
    const turn2 = await apiReq(gw1.port, token, `/v1/chats/${srcChatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        clientMessageId: 'f-u2',
        text: '原线分支：尝试接入外部 Redis 集群',
        targetRoleIds: [srcRoleId],
      }),
    })
    expect(turn2.status).toBe(202)
    for (let i = 0; i < 40 && seenPrompts.length < 2; i++) await new Promise(r => setTimeout(r, 60))

    // 4. Fork right at reply1 (should include Turn 1 user + reply1, EXCLUDING Turn 2 Redis discussion!)
    const forkRes = await apiReq(gw1.port, token, `/v1/chats/${srcChatId}/fork`, {
      method: 'POST',
      body: JSON.stringify({ upToMessageId: reply1.id, name: '产品方案评审 · 纯本地分支' }),
    })
    expect(forkRes.status).toBe(201)
    expect(forkRes.json.ok).toBe(true)
    expect(forkRes.json.name).toBe('产品方案评审 · 纯本地分支')
    expect(forkRes.json.copiedMessageCount).toBe(2)
    const forkChatId = forkRes.json.id
    expect(forkChatId).not.toBe(srcChatId)

    // Verify forked chat detail preserves custom persona & distinct role IDs
    const forkDetail = await apiReq(gw1.port, token, `/v1/chats/${forkChatId}`)
    const forkRole = forkDetail.json.roles[0]
    expect(forkRole.id).not.toBe(srcRoleId)
    expect(forkRole.systemPrompt).toBe('你是资深架构师，只给干货结论。')
    expect(forkRole.backendMode).toBe('cli')

    // Verify forked messages contain exact prefix & valid downloadable attachment
    const forkHist = await apiReq(gw1.port, token, `/v1/chats/${forkChatId}/messages?afterSeq=0&limit=50`)
    expect(forkHist.json.messages.length).toBe(2)
    expect(forkHist.json.messages[0].content).toContain('方案基底：坚持本地 SQLite 优先')
    expect(forkHist.json.messages[0].attachments?.length).toBe(1)
    const attId = forkHist.json.messages[0].attachments[0].id
    const attFetch = await fetch(`http://127.0.0.1:${gw1.port}/v1/chats/${forkChatId}/attachments/${attId}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(attFetch.status).toBe(200)
    expect(await attFetch.text()).toContain('延迟低于 50ms')

    // 5. Post a new message in the forked chat & verify prompt contains Turn 1 + Persona, NOT Turn 2 Redis!
    const forkTurn = await apiReq(gw1.port, token, `/v1/chats/${forkChatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        clientMessageId: 'f-b1',
        text: '在这个分支里我们只评估纯单机 SQLite 缓存方案',
        targetRoleIds: [forkRole.id],
      }),
    })
    expect(forkTurn.status).toBe(202)
    for (let i = 0; i < 40 && seenPrompts.length < 3; i++) await new Promise(r => setTimeout(r, 60))
    expect(seenPrompts[2]).toContain('你是资深架构师，只给干货结论。')
    expect(seenPrompts[2]).toContain('坚持本地 SQLite 优先')
    expect(seenPrompts[2]).not.toContain('Redis 集群')

    // Verify original chat was NOT polluted by the forked chat's new message
    const srcHistAfter = await apiReq(gw1.port, token, `/v1/chats/${srcChatId}/messages?afterSeq=0&limit=50`)
    expect(srcHistAfter.json.messages.some(m => m.content?.includes('纯单机 SQLite 缓存方案'))).toBe(false)

    // 6. Cold restart SQLite and confirm forked chat + messages survive intact
    await gw1.close()
    const gw2 = await startGw()
    cleanups.push(() => gw2.close())
    const chatsAfterRestart = await apiReq(gw2.port, token, '/v1/chats')
    expect(chatsAfterRestart.json.chats.some(c => c.id === forkChatId && c.name === '产品方案评审 · 纯本地分支')).toBe(true)
    const forkHistRestart = await apiReq(gw2.port, token, `/v1/chats/${forkChatId}/messages?afterSeq=0&limit=50`)
    expect(forkHistRestart.json.messages.length).toBeGreaterThanOrEqual(3)
  }, 25_000)
})
