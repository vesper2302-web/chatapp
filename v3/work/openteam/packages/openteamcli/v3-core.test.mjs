import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatFriendlyError, runHttpApi } from './local-cli-runner.mjs'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'
import { createSecretVault } from './secret-vault.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()
    try { await fn() } catch {}
  }
})

function makeTmpDir(prefix = 'xingyu-v3-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function apiReq(port, token, path, opts = {}) {
  const headers = { Authorization: `Bearer ${token}`, ...(opts.headers || {}) }
  if (opts.body && typeof opts.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { ...opts, headers })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, headers: res.headers, json, text }
}

describe('Xingyu v3 core upgrades (Qushui-inspired architecture)', () => {
  it('encrypts API keys via Windows DPAPI / AES-256-GCM vault with zero plaintext leakage', () => {
    const dir = makeTmpDir('xingyu-v3-vault-')
    const vaultPath = join(dir, 'secrets.dpapi.json')
    const secretVal = 'sk-super-secret-v3-key-987654321'

    const v1 = createSecretVault({ vaultPath })
    v1.setSecret('role:test:apiKey', secretVal)
    const rawOnDisk = readFileSync(vaultPath, 'utf8')
    expect(rawOnDisk).not.toContain(secretVal)
    expect(v1.info().encrypted).toBe(true)
    if (process.platform === 'win32') {
      expect(v1.info().mode).toBe('dpapi')
    }

    // Reopen fresh vault instance from disk and decrypt
    const v2 = createSecretVault({ vaultPath })
    expect(v2.getSecret('role:test:apiKey')).toBe(secretVal)
  })

  it('supports SQLite WAL, rev delta sync, 30-min tombstone undo, topic divider, memo mode, search, chunked upload, read receipts, auto-title, offline vendors, and CSRF protection', async () => {
    const dir = makeTmpDir('xingyu-v3-gw-')
    const dbPath = join(dir, 'xingyu-v3.db')
    const seenPrompts = []
    const seenFiles = []

    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token: 'test-v3-token',
      standaloneMode: true,
      dbPath,
      disableDpapi: true, // keep test ultra-fast; DPAPI is directly verified in the test above
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
      runLocalCli: async ({ prompt, files }) => {
        seenPrompts.push(prompt)
        seenFiles.push(files || [])
        return { text: `收到回复 #${seenPrompts.length}`, provider: 'mock-cli', model: 'mock-v3' }
      },
      runHttpApi: async ({ prompt, files }) => {
        seenPrompts.push(prompt)
        seenFiles.push(files || [])
        return { text: `API回复 #${seenPrompts.length}`, provider: 'mock-api', model: 'mock-v3' }
      },
    })
    cleanups.push(() => gw.close())

    // 1. Offline vendor assets (KaTeX, Marked, Highlight.js, rich-render, idb-cache) serve cleanly
    for (const assetPath of [
      '/vendor/katex.js',
      '/vendor/katex.css',
      '/vendor/marked.js',
      '/vendor/purify.js',
      '/vendor/highlight.js',
      '/rich-render.js',
      '/idb-cache.js',
      '/desktop/vendor/katex.js',
    ]) {
      const r = await fetch(`http://127.0.0.1:${gw.port}${assetPath}`)
      expect(r.status, `asset ${assetPath}`).toBe(200)
    }

    // 2. Origin CSRF guard blocks public cross-site mutating requests
    const csrfRes = await apiReq(gw.port, gw.token, '/v1/chats', {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' },
      body: JSON.stringify({ name: 'hack' }),
    })
    expect(csrfRes.status).toBe(403)
    expect(csrfRes.json?.error?.code).toBe('csrf_origin_blocked')

    // 3. Create a generic chat to verify auto-titling, secret stripping, topic divider, memo, search & undo
    const created = await apiReq(gw.port, gw.token, '/v1/chats', {
      method: 'POST',
      body: JSON.stringify({ name: '新群聊' }),
    })
    expect(created.status).toBe(201)
    const chatId = created.json.id
    const detail = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}`)
    const gptRole = detail.json.roles.find(r => r.site === 'chatgpt') || detail.json.roles[0]

    // Save an API key on the role and confirm it is NOT in plaintext inside SQLite DB
    const apiKeySecret = 'sk-never-plaintext-in-sqlite-12345'
    const patched = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/roles/${gptRole.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ backendMode: 'api', apiKey: apiKeySecret }),
    })
    expect(patched.status).toBe(200)
    expect(patched.json.hasApiKey).toBe(true)
    const dbRaw = readFileSync(dbPath).toString('utf8')
    expect(dbRaw).not.toContain(apiKeySecret)

    // 4. Memo mode (targetRoleIds: []) saves note cleanly without waking any AI
    const memoRes = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        clientMessageId: 'memo-1',
        text: '随手记：明天上午十点开会确认星语v3方案',
        targetRoleIds: [],
      }),
    })
    expect(memoRes.status).toBe(202)
    expect(memoRes.json.memo).toBe(true)
    await new Promise(r => setTimeout(r, 120))
    expect(seenPrompts.length).toBe(0)

    // 5. Full-text search finds the memo message, then 30-min tombstone delete hides it & restore brings it back
    const searchHit = await apiReq(gw.port, gw.token, `/v1/search?q=${encodeURIComponent('星语v3方案')}`)
    expect(searchHit.status).toBe(200)
    expect(searchHit.json.results.length).toBe(1)
    expect(searchHit.json.results[0].messageId).toBe(memoRes.json.messageId)

    const delRes = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/messages/${memoRes.json.messageId}`, {
      method: 'DELETE',
    })
    expect(delRes.status).toBe(200)
    expect(delRes.json.undoUntil).toBeGreaterThan(Date.now())

    const searchAfterDel = await apiReq(gw.port, gw.token, `/v1/search?q=${encodeURIComponent('星语v3方案')}`)
    expect(searchAfterDel.json.results.length).toBe(0)

    const restoreRes = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/messages/${memoRes.json.messageId}/restore`, {
      method: 'POST',
      body: '{}',
    })
    expect(restoreRes.status).toBe(200)
    expect(restoreRes.json.message.id).toBe(memoRes.json.messageId)
    const searchAfterRestore = await apiReq(gw.port, gw.token, `/v1/search?q=${encodeURIComponent('星语v3方案')}`)
    expect(searchAfterRestore.json.results.length).toBe(1)

    // 6. Send first AI message ("暗号蓝鲸"), then insert 「新话题」 divider, then send second message + chunked file
    const msg1 = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        clientMessageId: 'u-1',
        text: '帮我制定东京五日自由行攻略，顺便记住暗号蓝鲸',
        targetRoleIds: [gptRole.id],
      }),
    })
    expect(msg1.status).toBe(202)
    // Wait for batch dispatch + mock reply
    for (let i = 0; i < 40 && seenPrompts.length < 1; i++) await new Promise(r => setTimeout(r, 100))
    expect(seenPrompts.length).toBe(1)

    // Verify auto-title updated generic "新群聊" from the first user message in the chat
    const detailAfter1 = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}`)
    expect(detailAfter1.json.name).not.toBe('新群聊')
    expect(detailAfter1.json.name).toContain('随手记：明天上午十点开会确认星语')

    // Insert 「新话题」 divider
    const topicRes = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/topic`, {
      method: 'POST',
      body: JSON.stringify({ label: '新话题' }),
    })
    expect(topicRes.status).toBe(201)
    expect(topicRes.json.message.type).toBe('topic')

    // 7. Chunked binary upload (2 chunks) + attach via attachmentIds + verify AI read receipt!
    const part1 = Buffer.from('# Xingyu v3 Report\nLine 1: ')
    const part2 = Buffer.from('chunked upload payload verified!')
    const totalLen = part1.length + part2.length
    const initUp = await apiReq(gw.port, gw.token, '/v1/uploads/init', {
      method: 'POST',
      body: JSON.stringify({ chatId, fileName: 'v3-report.md', mimeType: 'text/markdown', size: totalLen }),
    })
    expect(initUp.status).toBe(201)
    const uploadId = initUp.json.uploadId

    const c1 = await fetch(`http://127.0.0.1:${gw.port}/v1/uploads/${uploadId}/chunk?offset=0`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${gw.token}`, 'Content-Type': 'application/octet-stream' },
      body: part1,
    })
    expect(c1.status).toBe(200)
    const c2 = await fetch(`http://127.0.0.1:${gw.port}/v1/uploads/${uploadId}/chunk?offset=${part1.length}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${gw.token}`, 'Content-Type': 'application/octet-stream' },
      body: part2,
    })
    expect(c2.status).toBe(200)
    const comp = await apiReq(gw.port, gw.token, `/v1/uploads/${uploadId}/complete`, { method: 'POST', body: '{}' })
    expect(comp.status).toBe(201)
    const attId = comp.json.attachment.id

    const msg2 = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        clientMessageId: 'u-2',
        text: '请总结这份新话题里的文档',
        targetRoleIds: [gptRole.id],
        attachmentIds: [attId],
      }),
    })
    expect(msg2.status).toBe(202)
    for (let i = 0; i < 40 && seenPrompts.length < 2; i++) await new Promise(r => setTimeout(r, 100))
    expect(seenPrompts.length).toBe(2)

    // Verify 「新话题」 cut off "暗号蓝鲸" from the 2nd prompt!
    expect(seenPrompts[1]).toContain('请总结这份新话题里的文档')
    expect(seenPrompts[1]).not.toContain('暗号蓝鲸')
    expect(seenFiles[1].length).toBe(1)
    expect(seenFiles[1][0].buffer.toString('utf8')).toContain('chunked upload payload verified!')

    // Wait briefly for read receipt persistence & check GET /messages
    await new Promise(r => setTimeout(r, 100))
    const msgsAfter = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/messages?afterSeq=0&limit=50`)
    const u2Msg = msgsAfter.json.messages.find(m => m.id === msg2.json.messageId)
    expect(u2Msg?.attachments?.[0]?.readBy).toContain(gptRole.name)
    const reply2 = msgsAfter.json.messages.find(m => m.type === 'assistant' && m.sourceMessageId === msg2.json.messageId)
    expect(reply2?.elapsedMs).toBeGreaterThan(0)
    expect(reply2?.charCount).toBeGreaterThan(0)

    // 8. Incremental delta sync + hot backup + storage stats
    const delta = await apiReq(gw.port, gw.token, '/v1/sync?sinceRev=0')
    expect(delta.status).toBe(200)
    expect(delta.json.rev).toBeGreaterThan(0)
    expect(delta.json.messages.length).toBeGreaterThan(0)
    const deltaUpToDate = await apiReq(gw.port, gw.token, `/v1/sync?sinceRev=${delta.json.rev}`)
    expect(deltaUpToDate.status).toBe(200)
    expect(deltaUpToDate.json.messages.length).toBe(0)

    const backup = await apiReq(gw.port, gw.token, '/v1/storage/backup', { method: 'POST', body: '{}' })
    expect(backup.status).toBe(200)
    expect(backup.json.ok).toBe(true)
    expect(existsSync(backup.json.path)).toBe(true)

    const stats = await apiReq(gw.port, gw.token, '/v1/storage/stats')
    expect(stats.status).toBe(200)
    expect(stats.json.engine).toBe('sqlite-wal')
    expect(stats.json.vault.encrypted).toBe(true)
    expect(stats.json.backups.length).toBeGreaterThanOrEqual(1)

    // 9. v3.1: Pin chat, inline edit + rerun, export Markdown & JSON, delete custom chat
    const pinRes = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}`, {
      method: 'PATCH',
      body: JSON.stringify({ pinned: true }),
    })
    expect(pinRes.status).toBe(200)
    expect(pinRes.json.pinned).toBe(true)
    const listAfterPin = await apiReq(gw.port, gw.token, '/v1/chats')
    expect(listAfterPin.json.chats[0].id).toBe(chatId)
    expect(listAfterPin.json.chats[0].pinned).toBe(true)

    // Inline edit user message + rerun AI
    const prevPromptCount = seenPrompts.length
    const editRes = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/messages/${msg2.json.messageId}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: '编辑后：请用三点总结这份新话题文档', rerun: true }),
    })
    expect(editRes.status).toBe(200)
    expect(editRes.json.message.content).toBe('编辑后：请用三点总结这份新话题文档')
    for (let i = 0; i < 40 && seenPrompts.length <= prevPromptCount; i++) await new Promise(r => setTimeout(r, 100))
    expect(seenPrompts.length).toBeGreaterThan(prevPromptCount)

    // Export Markdown & JSON
    const mdExp = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/export?format=md`)
    expect(mdExp.status).toBe(200)
    expect(mdExp.text).toContain('编辑后：请用三点总结这份新话题文档')
    expect(mdExp.text).toContain('### ✦ 新话题')
    const jsonExp = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}/export?format=json`)
    expect(jsonExp.status).toBe(200)
    expect(jsonExp.json.version).toBe(3)
    expect(jsonExp.json.chat.pinned).toBe(true)

    // Delete custom chat cleanly
    const delChat = await apiReq(gw.port, gw.token, `/v1/chats/${chatId}`, { method: 'DELETE' })
    expect(delChat.status).toBe(200)
    expect(delChat.json.ok).toBe(true)
    const listAfterDel = await apiReq(gw.port, gw.token, '/v1/chats')
    expect(listAfterDel.json.chats.some(c => c.id === chatId)).toBe(false)
  }, 25_000)

  it('retries transient HTTP 429/503 API errors with backoff and translates errors to clear Chinese', async () => {
    let calls = 0
    const mockFetch = async () => {
      calls += 1
      if (calls === 1) return new Response(JSON.stringify({ error: { message: 'rate limit' } }), { status: 429 })
      if (calls === 2) return new Response(JSON.stringify({ error: { message: 'overloaded' } }), { status: 503 })
      return new Response(JSON.stringify({
        choices: [{ message: { content: '重试后成功返回内容' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    const res = await runHttpApi({
      provider: 'deepseek',
      apiBaseUrl: 'https://mock.local/v1',
      apiKey: 'sk-test',
      apiModel: 'deepseek-chat',
      prompt: '你好',
      maxRetries: 2,
      retryDelayMs: 20,
      fetchImpl: mockFetch,
    })
    expect(calls).toBe(3)
    expect(res.text).toBe('重试后成功返回内容')

    expect(formatFriendlyError(new Error('401 Unauthorized'), 'GPT')).toContain('身份认证失败')
    expect(formatFriendlyError(new Error('429 Too Many Requests'), 'Gemini')).toContain('限流')
    expect(formatFriendlyError(new Error('connect ECONNREFUSED 127.0.0.1:11434'), 'Ollama')).toContain('连接服务失败')
  })

  it('automatically falls back to next free port when requested port is busy', async () => {
    const blocker = createServer()
    await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise(resolve => blocker.close(resolve)))
    const busyPort = blocker.address().port

    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: busyPort,
      allowPortFallback: true,
      token: 'fallback-tok',
      standaloneMode: true,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    cleanups.push(() => gw.close())
    expect(gw.port).toBeGreaterThan(busyPort)
    const health = await fetch(`http://127.0.0.1:${gw.port}/v1/health`).then(r => r.json())
    expect(health.ok).toBe(true)
  })

  it('supports stopChat (cleanly aborts in-flight generation) and dynamic add/delete roles with persisted systemPrompt', async () => {
    const dir = makeTmpDir('xingyu-v3-2-')
    const dbPath = join(dir, 'xingyu-v3-2.db')
    let aborted = false
    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token: 'v32-tok',
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
      runLocalCli: async ({ signal }) => new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve({ text: 'never', provider: 'mock', model: 'm' }), 15_000)
        signal?.addEventListener('abort', () => {
          aborted = true
          clearTimeout(t)
          reject(new Error('已停止生成'))
        }, { once: true })
      }),
    })
    cleanups.push(() => gw.close())

    // Add a custom role with systemPrompt
    const added = await apiReq(gw.port, gw.token, '/v1/chats/chat-star-main/roles', {
      method: 'POST',
      body: JSON.stringify({
        name: '架构审稿官',
        site: 'claude',
        backendMode: 'cli',
        systemPrompt: '你是资深系统架构师，擅长一针见血找出隐患。',
      }),
    })
    expect(added.status).toBe(201)
    expect(added.json.systemPrompt).toContain('资深系统架构师')

    // Trigger a slow generation and stop it cleanly via POST /v1/chats/:id/stop
    const sent = await apiReq(gw.port, gw.token, '/v1/chats/chat-star-main/messages', {
      method: 'POST',
      body: JSON.stringify({
        clientMessageId: 'stop-test-1',
        text: '请长篇大论分析',
        targetRoleIds: [added.json.id],
      }),
    })
    expect(sent.status).toBe(202)
    await new Promise(r => setTimeout(r, 1700)) // let batch flush and enter runLocalCli

    const stopRes = await apiReq(gw.port, gw.token, '/v1/chats/chat-star-main/stop', { method: 'POST', body: '{}' })
    expect(stopRes.status).toBe(200)
    expect(stopRes.json.ok).toBe(true)
    expect(aborted).toBe(true)

    // No error bubble left behind after clean stop!
    const hist = await apiReq(gw.port, gw.token, '/v1/chats/chat-star-main/messages?afterSeq=0&limit=50')
    expect(hist.json.messages.some(m => m.status === 'error')).toBe(false)

    // Delete the custom role cleanly
    const delRole = await apiReq(gw.port, gw.token, `/v1/chats/chat-star-main/roles/${added.json.id}`, { method: 'DELETE' })
    expect(delRole.status).toBe(200)
    expect(delRole.json.ok).toBe(true)
  }, 15_000)
})
