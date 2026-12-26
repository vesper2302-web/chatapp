import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.16 rich UX: replyToMessageId persistence & long code block fold markup', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch {}
    }
  })

  it('persists replyToMessageId across SQLite restart and serves v3.16 rich-render.js with code-fold & sanitization guards', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyu-v3-rich-ux-'))
    const dbPath = path.join(tmpDir, 'xingyu-ux.db')
    const token = 'rich-ux-tok'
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

    // 1. Verify rich-render.js serves v3.16 folding logic and DOMPurify allowlist
    const richJs = await fetch(`${base1}/rich-render.js`).then(r => r.text())
    expect(richJs).toContain('CODE_FOLD_LINE_THRESHOLD = 14')
    expect(richJs).toContain('xy-code-collapsed')
    expect(richJs).toContain('data-toggle-code')
    expect(richJs).toContain('DOMPurify.sanitize')

    // 2. Post an anchor message, then a reply quoting it via replyToMessageId
    const chatsRes = await fetch(`${base1}/v1/chats`, { headers }).then(r => r.json())
    const chatId = chatsRes.chats[0].id

    const m1 = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientMessageId: 'ux-m1', text: '这是第一条被引用锚点消息', targetRoleIds: [] }),
    }).then(r => r.json())
    expect(m1.messageId).toBeTruthy()

    const m2 = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientMessageId: 'ux-m2',
        text: '针对上述锚点消息的跟进回复',
        replyToMessageId: m1.messageId,
        targetRoleIds: [],
      }),
    }).then(r => r.json())
    expect(m2.messageId).toBeTruthy()

    // 3. Restart gateway and confirm replyToMessageId persists cleanly in SQLite
    await gw1.close()
    const gw2 = await startGw()
    cleanups.push(() => gw2.close())
    const hist = await fetch(`http://127.0.0.1:${gw2.port}/v1/chats/${encodeURIComponent(chatId)}/messages?afterSeq=0&limit=50`, { headers }).then(r => r.json())
    const loadedReply = hist.messages.find(m => m.id === m2.messageId)
    expect(loadedReply).toBeTruthy()
    expect(loadedReply.replyToMessageId).toBe(m1.messageId)
  }, 20_000)
})
