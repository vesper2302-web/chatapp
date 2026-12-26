import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.19 pinned chat context note persistence, fork inheritance, and AI prompt injection', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch {}
    }
  })

  it('persists contextNote across SQLite restarts, injects it into AI prompts, inherits on fork, and clears cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyu-v3-context-note-'))
    const dbPath = path.join(tmpDir, 'xingyu-note.db')
    const token = 'note-secret-tok'
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const capturedPrompts = []

    const startGw = () => createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
      runLocalCli: async (opts) => {
        capturedPrompts.push(String(opts.prompt || ''))
        return { text: '已按本群项目规范响应。', provider: 'mock-cli', model: 'mock-v3' }
      },
    })

    const gw1 = await startGw()
    cleanups.push(async () => {
      try { await gw1.close() } catch {}
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })
    const base1 = `http://127.0.0.1:${gw1.port}`

    const chatsRes = await fetch(`${base1}/v1/chats`, { headers }).then(r => r.json())
    const chat = chatsRes.chats[0]
    const gpt = chat.roles.find(r => r.name.includes('GPT'))
    await fetch(`${base1}/v1/chats/${encodeURIComponent(chat.id)}/roles/${encodeURIComponent(gpt.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ backendMode: 'cli', cliCommand: 'codex' }),
    })

    const noteText = '本项目使用 Node 24 + SQLite WAL，严禁修改 v2 目录，所有回答必须先给结论。'
    const patched = await fetch(`${base1}/v1/chats/${encodeURIComponent(chat.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ contextNote: noteText }),
    }).then(r => r.json())
    expect(patched.contextNote).toBe(noteText)

    // 1. Send message -> verify AI prompt contains the injected contextNote!
    await fetch(`${base1}/v1/chats/${encodeURIComponent(chat.id)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientMessageId: 'note-u1', text: '请给优化建议', targetRoleIds: [gpt.id] }),
    })
    for (let i = 0; i < 30 && capturedPrompts.length < 1; i++) {
      await new Promise(r => setTimeout(r, 80))
    }
    expect(capturedPrompts.length).toBe(1)
    expect(capturedPrompts[0]).toContain('本群共享项目背景')
    expect(capturedPrompts[0]).toContain(noteText)

    // 2. Fork chat -> forked branch inherits contextNote
    const forked = await fetch(`${base1}/v1/chats/${encodeURIComponent(chat.id)}/fork`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '背景继承分支' }),
    }).then(r => r.json())
    const forkedDetail = await fetch(`${base1}/v1/chats/${encodeURIComponent(forked.id)}`, { headers }).then(r => r.json())
    expect(forkedDetail.contextNote).toBe(noteText)

    // 3. HTML export includes escaped contextNote
    const html = await fetch(`${base1}/v1/chats/${encodeURIComponent(chat.id)}/export?format=html`, { headers }).then(r => r.text())
    expect(html).toContain('本群置顶项目背景')
    expect(html).toContain('Node 24 + SQLite WAL')

    // 4. Restart SQLite gateway -> verify contextNote survives
    await gw1.close()
    const gw2 = await startGw()
    cleanups.push(() => gw2.close())
    const base2 = `http://127.0.0.1:${gw2.port}`

    const restarted = await fetch(`${base2}/v1/chats/${encodeURIComponent(chat.id)}`, { headers }).then(r => r.json())
    expect(restarted.contextNote).toBe(noteText)

    // 5. Clear contextNote -> next prompt does NOT contain injected block
    const cleared = await fetch(`${base2}/v1/chats/${encodeURIComponent(chat.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ contextNote: '' }),
    }).then(r => r.json())
    expect(cleared.contextNote).toBe('')

    await fetch(`${base2}/v1/chats/${encodeURIComponent(chat.id)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientMessageId: 'note-u2', text: '再次提问', targetRoleIds: [gpt.id] }),
    })
    for (let i = 0; i < 30 && capturedPrompts.length < 2; i++) {
      await new Promise(r => setTimeout(r, 80))
    }
    expect(capturedPrompts.length).toBe(2)
    expect(capturedPrompts[1]).not.toContain('本群共享项目背景')
  }, 20_000)
})
