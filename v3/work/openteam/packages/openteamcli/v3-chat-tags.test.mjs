import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.17 chat category tags persistence, API filtering, and restart survival', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch {}
    }
  })

  it('creates, updates, filters, clears, and persists chat tags across SQLite restart', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyu-v3-chat-tags-'))
    const dbPath = path.join(tmpDir, 'xingyu-tags.db')
    const token = 'tags-secret-tok'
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

    // 1. Create a chat with initial tag "dev"
    const devChat = await fetch(`${base1}/v1/chats`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '内核重构群', kind: 'group', tag: 'dev' }),
    }).then(r => r.json())
    expect(devChat.id).toBeTruthy()
    expect(devChat.tag).toBe('dev')

    // 2. Create another chat without tag, then PATCH it to "idea"
    const ideaChat = await fetch(`${base1}/v1/chats`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '产品灵感池', kind: 'group' }),
    }).then(r => r.json())
    const patched = await fetch(`${base1}/v1/chats/${encodeURIComponent(ideaChat.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ tag: 'idea' }),
    }).then(r => r.json())
    expect(patched.tag).toBe('idea')

    // 3. Query /v1/chats?tag=dev and /v1/chats?tag=idea
    const onlyDev = await fetch(`${base1}/v1/chats?tag=dev`, { headers }).then(r => r.json())
    expect(onlyDev.chats.length).toBe(1)
    expect(onlyDev.chats[0].id).toBe(devChat.id)

    const onlyIdea = await fetch(`${base1}/v1/chats?tag=idea`, { headers }).then(r => r.json())
    expect(onlyIdea.chats.length).toBe(1)
    expect(onlyIdea.chats[0].id).toBe(ideaChat.id)

    // 4. Restart gateway and verify both tags survive SQLite restart
    await gw1.close()
    const gw2 = await startGw()
    cleanups.push(() => gw2.close())
    const base2 = `http://127.0.0.1:${gw2.port}`

    const restartedDev = await fetch(`${base2}/v1/chats/${encodeURIComponent(devChat.id)}`, { headers }).then(r => r.json())
    expect(restartedDev.tag).toBe('dev')
    const restartedList = await fetch(`${base2}/v1/chats?tag=idea`, { headers }).then(r => r.json())
    expect(restartedList.chats.length).toBe(1)
    expect(restartedList.chats[0].id).toBe(ideaChat.id)

    // 5. Clear tag via PATCH { tag: '' }
    const cleared = await fetch(`${base2}/v1/chats/${encodeURIComponent(ideaChat.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ tag: '' }),
    }).then(r => r.json())
    expect(cleared.tag).toBe('')
    const afterClear = await fetch(`${base2}/v1/chats?tag=idea`, { headers }).then(r => r.json())
    expect(afterClear.chats.length).toBe(0)
  }, 20_000)
})
