import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.13 composite search filters (role / starred / attachment / chatId)', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch {}
    }
  })

  it('filters by roleName, starredOnly, hasAttachment, chatId, empty-query browse, and excludes soft-deleted rows', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyu-v3-search-filters-'))
    const gateway = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token: 'search-filter-token',
      standaloneMode: true,
      dbPath: path.join(tmpDir, 'xingyu-search.db'),
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
      runLocalCli: async (opts) => ({
        text: `来自 ${opts.role?.name || opts.cliCommand || 'AI'} 的量子架构分析：支持 FTS5 复合过滤与快速检索。`,
        model: `${opts.role?.name || 'mock'}-model`,
        provider: 'mock',
        elapsedMs: 120,
      }),
    })
    cleanups.push(async () => {
      await gateway.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })

    const base = `http://127.0.0.1:${gateway.port}`
    const headers = { Authorization: 'Bearer search-filter-token', 'Content-Type': 'application/json' }

    const chatsRes = await fetch(`${base}/v1/chats`, { headers }).then(r => r.json())
    const chatA = chatsRes.chats[0]
    const gpt = chatA.roles.find(r => r.name.includes('GPT'))
    const gemini = chatA.roles.find(r => r.name.includes('Gemini'))

    for (const r of [gpt, gemini]) {
      await fetch(`${base}/v1/chats/${encodeURIComponent(chatA.id)}/roles/${encodeURIComponent(r.id)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ backendMode: 'cli', cliCommand: 'codex' }),
      })
    }

    // 1. Post a user message with a Markdown file attachment targeting both GPT & Gemini
    const post1Res = await fetch(`${base}/v1/chats/${encodeURIComponent(chatA.id)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientMessageId: 'sf-msg-1',
        text: '请评审附件里的量子架构方案',
        targetRoleIds: [gpt.id, gemini.id],
        files: [{
          name: 'architecture-spec.md',
          mimeType: 'text/markdown',
          dataBase64: Buffer.from('# Quantum Search Spec\nComposite filters work.', 'utf8').toString('base64'),
        }],
      }),
    })
    expect(post1Res.status).toBe(202)
    const post1 = await post1Res.json()
    expect(post1.attachments).toHaveLength(1)

    // Wait for both AI replies to settle
    let settledMsgs = null
    for (let i = 0; i < 40; i++) {
      const c = await fetch(`${base}/v1/chats/${encodeURIComponent(chatA.id)}/messages?afterSeq=0&limit=50`, { headers }).then(r => r.json())
      const msgs = c.messages || []
      const assistants = msgs.filter(m => m.type === 'assistant' && m.status === 'received')
      if (assistants.length >= 2) {
        settledMsgs = msgs
        break
      }
      await new Promise(r => setTimeout(r, 80))
    }
    expect(settledMsgs).toBeTruthy()
    const gptMsg = settledMsgs.find(m => m.roleId === gpt.id)
    const geminiMsg = settledMsgs.find(m => m.roleId === gemini.id)
    expect(gptMsg && geminiMsg).toBeTruthy()

    // Star only Gemini's reply
    const starRes = await fetch(`${base}/v1/chats/${encodeURIComponent(chatA.id)}/messages/${encodeURIComponent(geminiMsg.id)}/star`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ starred: true }),
    }).then(r => r.json())
    expect(starRes.ok).toBe(true)

    // Create a second chat with a matching keyword to verify chatId isolation
    const chatBRes = await fetch(`${base}/v1/chats`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '第二研究群', kind: 'group' }),
    }).then(r => r.json())
    const chatBId = chatBRes.id || chatBRes.chat?.id
    const postBRes = await fetch(`${base}/v1/chats/${encodeURIComponent(chatBId)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientMessageId: 'sf-msg-b', text: '第二群的量子架构随手记', targetRoleIds: [] }),
    })
    expect(postBRes.status).toBe(202)

    // Create and soft-delete a message that should NEVER show up
    const postDelRes = await fetch(`${base}/v1/chats/${encodeURIComponent(chatA.id)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientMessageId: 'sf-msg-del', text: '即将删除的量子架构草稿', targetRoleIds: [] }),
    })
    expect(postDelRes.status).toBe(202)
    const postDel = await postDelRes.json()
    const delId = postDel.messageId
    expect(delId).toBeTruthy()
    await fetch(`${base}/v1/chats/${encodeURIComponent(chatA.id)}/messages/${encodeURIComponent(delId)}`, {
      method: 'DELETE',
      headers,
    })

    // A) Filter by roleName=Gemini + keyword
    const t0 = performance.now()
    const rGemini = await fetch(`${base}/v1/search?q=${encodeURIComponent('量子架构')}&roleName=Gemini`, { headers }).then(r => r.json())
    const elapsedMs = performance.now() - t0
    expect(rGemini.ok).toBe(true)
    expect(rGemini.results.length).toBe(1)
    expect(rGemini.results[0].messageId).toBe(geminiMsg.id)
    expect(rGemini.results[0].starred).toBe(true)
    expect(elapsedMs).toBeLessThan(150)

    // B) Filter by starredOnly=1 without any query keyword (browse mode)
    const rStarOnly = await fetch(`${base}/v1/search?starredOnly=1`, { headers }).then(r => r.json())
    expect(rStarOnly.ok).toBe(true)
    expect(rStarOnly.results.length).toBe(1)
    expect(rStarOnly.results[0].messageId).toBe(geminiMsg.id)

    // C) Filter by hasAttachment=1 without keyword
    const rAttachOnly = await fetch(`${base}/v1/search?hasAttachment=1`, { headers }).then(r => r.json())
    expect(rAttachOnly.ok).toBe(true)
    expect(rAttachOnly.results.length).toBe(1)
    expect(rAttachOnly.results[0].hasAttachment).toBe(true)
    expect(rAttachOnly.results[0].attachmentCount).toBe(1)
    expect(rAttachOnly.results[0].roleName).toBe('我')

    // D) Filter by roleName=我 + chatId=chatBId
    const rChatB = await fetch(`${base}/v1/search?roleName=${encodeURIComponent('我')}&chatId=${encodeURIComponent(chatBId)}`, { headers }).then(r => r.json())
    expect(rChatB.ok).toBe(true)
    expect(rChatB.results.length).toBe(1)
    expect(rChatB.results[0].chatId).toBe(chatBId)

    // E) Composite filter: q + roleName=GPT + starredOnly=1 -> 0 hits (GPT wasn't starred)
    const rNone = await fetch(`${base}/v1/search?q=${encodeURIComponent('量子架构')}&roleName=GPT&starredOnly=1`, { headers }).then(r => r.json())
    expect(rNone.ok).toBe(true)
    expect(rNone.results.length).toBe(0)

    // F) Ensure soft-deleted message is never returned even in broad keyword search
    const rAll = await fetch(`${base}/v1/search?q=${encodeURIComponent('量子架构')}`, { headers }).then(r => r.json())
    expect(rAll.results.some(x => x.messageId === delId)).toBe(false)
    expect(rAll.results.length).toBe(4) // chatA user + GPT + Gemini + chatB memo
  }, 20_000)
})
