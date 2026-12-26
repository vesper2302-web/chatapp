import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.20 atomic batch message operations (star / unstar / delete / restore)', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch {}
    }
  })

  it('batch stars, unstars, soft-deletes, restores tombstones in seq order, validates bad payloads, and persists across restart', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyu-v3-batch-ops-'))
    const dbPath = path.join(tmpDir, 'xingyu-batch.db')
    const token = 'batch-secret-tok'
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

    const startGw = () => createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })

    const gw1 = await startGw()
    cleanups.push(async () => {
      try { await gw1.close() } catch {}
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })
    const base1 = `http://127.0.0.1:${gw1.port}`

    const chatsRes = await fetch(`${base1}/v1/chats`, { headers }).then(r => r.json())
    const chatId = chatsRes.chats[0].id

    const msgIds = []
    for (let i = 1; i <= 4; i++) {
      const r = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientMessageId: `b-m-${i}`, text: `批量测试消息条目 #${i}`, targetRoleIds: [] }),
      }).then(x => x.json())
      msgIds.push(r.messageId)
    }

    // 1. Validation guards: bad action & empty ids -> 400
    const badAct = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages/batch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'explode', messageIds: [msgIds[0]] }),
    })
    expect(badAct.status).toBe(400)
    const emptyIds = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages/batch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'star', messageIds: [] }),
    })
    expect(emptyIds.status).toBe(400)

    // 2. Batch star first 3 messages
    const starRes = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages/batch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'star', messageIds: msgIds.slice(0, 3) }),
    }).then(r => r.json())
    expect(starRes.ok).toBe(true)
    expect(starRes.affectedIds).toHaveLength(3)

    const bm1 = await fetch(`${base1}/v1/bookmarks?chatId=${encodeURIComponent(chatId)}`, { headers }).then(r => r.json())
    expect(bm1.bookmarks).toHaveLength(3)

    // 3. Batch unstar 1 message -> 2 remain
    const unstarRes = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages/batch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'unstar', messageIds: [msgIds[0]] }),
    }).then(r => r.json())
    expect(unstarRes.ok).toBe(true)
    const bm2 = await fetch(`${base1}/v1/bookmarks?chatId=${encodeURIComponent(chatId)}`, { headers }).then(r => r.json())
    expect(bm2.bookmarks).toHaveLength(2)

    // 4. Batch soft-delete messages #2 and #3 -> excluded from messages & search
    const delRes = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages/batch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'delete', messageIds: [msgIds[1], msgIds[2]] }),
    }).then(r => r.json())
    expect(delRes.ok).toBe(true)
    expect(delRes.removedIds).toHaveLength(2)

    const histAfterDel = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages?afterSeq=0&limit=50`, { headers }).then(r => r.json())
    expect(histAfterDel.messages.map(m => m.id)).toEqual([msgIds[0], msgIds[3]])

    const searchAfterDel = await fetch(`${base1}/v1/search?q=${encodeURIComponent('批量测试消息条目')}`, { headers }).then(r => r.json())
    expect(searchAfterDel.results).toHaveLength(2)

    // 5. Batch restore messages #2 and #3 -> return in original seq order & survive SQLite restart
    const restoreRes = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages/batch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'restore', messageIds: [msgIds[2], msgIds[1]] }),
    }).then(r => r.json())
    expect(restoreRes.ok).toBe(true)
    expect(restoreRes.affectedIds).toHaveLength(2)

    await gw1.close()
    const gw2 = await startGw()
    cleanups.push(() => gw2.close())
    const histAfterRestart = await fetch(`http://127.0.0.1:${gw2.port}/v1/chats/${encodeURIComponent(chatId)}/messages?afterSeq=0&limit=50`, { headers }).then(r => r.json())
    expect(histAfterRestart.messages.map(m => m.id)).toEqual(msgIds)
  }, 20_000)
})
