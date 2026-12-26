import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

const tmpDirs = []
const cleanups = []

function makeTmpDir(prefix = 'xingyu-v3-bm-') {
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

describe('Xingyu v3.6 Bookmarks (starred messages) end-to-end', () => {
  it('toggles stars, persists across SQLite restart, broadcasts WS updates, filters /v1/bookmarks, and excludes soft-deleted tombstones', async () => {
    const dir = makeTmpDir()
    const dbPath = join(dir, 'xingyu-bm.db')
    const token = 'bm-secret-tok'

    const startGw = async () => createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      runLocalCli: async () => ({
        text: '关键架构结论：使用 SQLite WAL + FTS5 可实现毫秒级离线检索。',
        provider: 'mock-cli',
        model: 'mock-v3',
      }),
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })

    const gw1 = await startGw()
    cleanups.push(() => gw1.close())

    // Create chat & send a message so we get both a user message and an AI reply
    const created = await apiReq(gw1.port, token, '/v1/chats', {
      method: 'POST',
      body: JSON.stringify({ name: '书签实测群' }),
    })
    expect(created.status).toBe(201)
    const chatId = created.json.id
    const detail = await apiReq(gw1.port, token, `/v1/chats/${chatId}`)
    const roleId = detail.json.roles[0].id
    await apiReq(gw1.port, token, `/v1/chats/${chatId}/roles/${roleId}`, {
      method: 'PATCH',
      body: JSON.stringify({ backendMode: 'cli', cliCommand: 'codex' }),
    })

    // Connect native Node 24 WebSocket client to observe real-time star broadcasts
    const wsEvents = []
    const ws = new WebSocket(`ws://127.0.0.1:${gw1.port}/v1/events`)
    cleanups.push(() => new Promise(r => { try { ws.close() } catch {}; r() }))
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token })))
      ws.addEventListener('message', raw => {
        const ev = JSON.parse(String(raw.data))
        wsEvents.push(ev)
        if (ev.type === 'auth.ok') {
          ws.send(JSON.stringify({ type: 'subscribe', chatId, afterEventId: 0 }))
          resolve()
        }
      })
      ws.addEventListener('error', reject)
    })

    const posted = await apiReq(gw1.port, token, `/v1/chats/${chatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ clientMessageId: 'bm-u1', text: '请给出核心架构结论', targetRoleIds: [roleId] }),
    })
    expect(posted.status).toBe(202)

    let assistantMsg = null
    for (let i = 0; i < 40; i++) {
      const hist = await apiReq(gw1.port, token, `/v1/chats/${chatId}/messages?afterSeq=0&limit=20`)
      assistantMsg = hist.json.messages.find(m => m.type === 'assistant' && m.status === 'received')
      if (assistantMsg) break
      await new Promise(r => setTimeout(r, 80))
    }
    expect(assistantMsg).toBeTruthy()
    const beforeRev = (await apiReq(gw1.port, token, `/v1/sync?sinceRev=0`)).json.rev

    // Star the assistant reply (toggle from false -> true)
    const starRes = await apiReq(gw1.port, token, `/v1/chats/${chatId}/messages/${assistantMsg.id}/star`, {
      method: 'POST',
      body: '{}',
    })
    expect(starRes.status).toBe(200)
    expect(starRes.json.starred).toBe(true)
    expect(starRes.json.message.starred).toBe(true)
    expect(starRes.json.rev).toBeGreaterThan(beforeRev)

    // Verify incremental delta sync returns the starred message
    const delta = await apiReq(gw1.port, token, `/v1/sync?sinceRev=${beforeRev}`)
    expect(delta.status).toBe(200)
    const synced = delta.json.messages.find(m => m.id === assistantMsg.id)
    expect(synced?.starred).toBe(true)

    // Verify WebSocket broadcast received starred: true
    await new Promise(r => setTimeout(r, 120))
    expect(wsEvents.some(ev => ev.type === 'message.updated' && ev.data?.id === assistantMsg.id && ev.data?.starred === true)).toBe(true)

    // Verify GET /v1/bookmarks globally & by chatId
    const bmAll = await apiReq(gw1.port, token, '/v1/bookmarks')
    expect(bmAll.status).toBe(200)
    expect(bmAll.json.bookmarks.length).toBe(1)
    expect(bmAll.json.bookmarks[0].messageId).toBe(assistantMsg.id)
    expect(bmAll.json.bookmarks[0].chatName).toBe('书签实测群')

    const bmOther = await apiReq(gw1.port, token, '/v1/bookmarks?chatId=non-existent')
    expect(bmOther.json.bookmarks.length).toBe(0)

    // Export Markdown & JSON should mark the starred message
    const mdExp = await apiReq(gw1.port, token, `/v1/chats/${chatId}/export?format=md`)
    expect(mdExp.text).toContain('⭐')
    const jsonExp = await apiReq(gw1.port, token, `/v1/chats/${chatId}/export?format=json`)
    expect(jsonExp.json.messages.find(m => m.id === assistantMsg.id)?.starred).toBe(true)

    // Soft-delete should hide it from bookmarks, restore should bring it right back!
    const delRes = await apiReq(gw1.port, token, `/v1/chats/${chatId}/messages/${assistantMsg.id}`, { method: 'DELETE' })
    expect(delRes.status).toBe(200)
    expect((await apiReq(gw1.port, token, '/v1/bookmarks')).json.bookmarks.length).toBe(0)

    const restoreRes = await apiReq(gw1.port, token, `/v1/chats/${chatId}/messages/${assistantMsg.id}/restore`, {
      method: 'POST',
      body: '{}',
    })
    expect(restoreRes.status).toBe(200)
    expect((await apiReq(gw1.port, token, '/v1/bookmarks')).json.bookmarks.length).toBe(1)

    // Close gateway and cold-restart against the SAME SQLite file to verify persistence!
    await gw1.close()
    const gw2 = await startGw()
    cleanups.push(() => gw2.close())
    const bmAfterRestart = await apiReq(gw2.port, token, '/v1/bookmarks')
    expect(bmAfterRestart.status).toBe(200)
    expect(bmAfterRestart.json.bookmarks.length).toBe(1)
    expect(bmAfterRestart.json.bookmarks[0].messageId).toBe(assistantMsg.id)

    // Explicit unstar -> bookmarks becomes empty
    const unstarRes = await apiReq(gw2.port, token, `/v1/chats/${chatId}/messages/${assistantMsg.id}/star`, {
      method: 'POST',
      body: JSON.stringify({ starred: false }),
    })
    expect(unstarRes.status).toBe(200)
    expect(unstarRes.json.starred).toBe(false)
    expect((await apiReq(gw2.port, token, '/v1/bookmarks')).json.bookmarks.length).toBe(0)
  }, 25_000)
})
