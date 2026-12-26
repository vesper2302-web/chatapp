import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.18 standalone HTML archive export & multi-AI efficiency analytics', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch {}
    }
  })

  it('exports XSS-safe standalone HTML with topic TOC and computes per-role latency/word analytics', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyu-v3-analytics-'))
    const dbPath = path.join(tmpDir, 'xingyu-an.db')
    const token = 'an-secret-tok'
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

    const gateway = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
      runLocalCli: async (opts) => {
        const isGpt = opts.provider === 'chatgpt' || String(opts.role?.name || '').includes('GPT')
        await new Promise(r => setTimeout(r, isGpt ? 40 : 240))
        return {
          text: isGpt
            ? 'GPT 快速精炼回复：支持 **HTML 归档** 与 `<script>alert(1)</script>` 防注入。'
            : 'Gemini 深度展开回复：包含完整架构对比、性能压测指标、SQLite WAL 持久化、移动端多端同步细节、离线缓存一致性验证与多模型同题横向对比分析，共计提供详尽的工程落地方案与回归验证清单。',
          provider: 'mock-cli',
          model: isGpt ? 'gpt-fast' : 'gemini-deep',
        }
      },
    })
    cleanups.push(async () => {
      await gateway.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })

    const base = `http://127.0.0.1:${gateway.port}`
    const chatsRes = await fetch(`${base}/v1/chats`, { headers }).then(r => r.json())
    const chat = chatsRes.chats[0]
    const gpt = chat.roles.find(r => r.name.includes('GPT'))
    const gemini = chat.roles.find(r => r.name.includes('Gemini'))

    for (const r of [gpt, gemini]) {
      await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/roles/${encodeURIComponent(r.id)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ backendMode: 'cli', cliCommand: 'codex' }),
      })
    }

    // Insert a topic divider, then post a question with an XSS payload + attachment to both AIs
    await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/topic`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ label: '安全归档评审' }),
    })
    const postRes = await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientMessageId: 'an-msg-1',
        text: '测试 <img src=x onerror=alert(1)> 归档与效率统计',
        targetRoleIds: [gpt.id, gemini.id],
        mode: 'parallel',
        files: [{ name: 'bench.md', mimeType: 'text/markdown', dataBase64: Buffer.from('# bench', 'utf8').toString('base64') }],
      }),
    })
    expect(postRes.status).toBe(202)

    let settled = null
    for (let i = 0; i < 40; i++) {
      const hist = await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/messages?afterSeq=0&limit=50`, { headers }).then(r => r.json())
      const doneAi = (hist.messages || []).filter(m => m.type === 'assistant' && m.status === 'received')
      if (doneAi.length >= 2) {
        settled = hist.messages
        break
      }
      await new Promise(r => setTimeout(r, 80))
    }
    expect(settled).toBeTruthy()
    const gptMsg = settled.find(m => m.roleId === gpt.id)
    const gemMsg = settled.find(m => m.roleId === gemini.id)

    // Star GPT's reply
    await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/messages/${encodeURIComponent(gptMsg.id)}/star`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ starred: true }),
    })

    // 1. Verify GET /v1/chats/:id/analytics
    const analytics = await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/analytics`, { headers }).then(r => r.json())
    expect(analytics.ok).toBe(true)
    expect(analytics.userMessages).toBe(1)
    expect(analytics.assistantMessages).toBe(2)
    expect(analytics.topicCount).toBe(1)
    expect(analytics.starredMessages).toBe(1)
    expect(analytics.attachmentCount).toBe(1)
    expect(analytics.fastestRole?.roleId).toBe(gpt.id)
    expect(analytics.mostVerboseRole?.roleId).toBe(gemini.id)
    const gptRow = analytics.roles.find(r => r.roleId === gpt.id)
    const gemRow = analytics.roles.find(r => r.roleId === gemini.id)
    expect(gptRow.replies).toBe(1)
    expect(gptRow.starredReplies).toBe(1)
    expect(gemRow.replies).toBe(1)
    expect(gemRow.totalChars).toBeGreaterThan(gptRow.totalChars)

    // 2. Verify GET /v1/chats/:id/export?format=html
    const htmlRes = await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/export?format=html`, { headers })
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.headers.get('content-type')).toContain('text/html')
    const html = await htmlRes.text()
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('prefers-color-scheme:dark')
    expect(html).toContain('安全归档评审')
    expect(html).toContain('★ 已收藏')
    expect(html).toContain('bench.md')
    // Must escape raw XSS payloads!
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('<img src=x onerror=alert(1)>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  }, 20_000)
})
