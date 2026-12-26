import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()
    try { await fn() } catch {}
  }
})

function makeTmpDir(prefix = 'xingyu-v3-stress-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function req(port, token, path, opts = {}) {
  const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) }
  if (opts.body && typeof opts.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { ...opts, headers })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text }
}

describe('Xingyu v3 stress, crash-recovery persistence, concurrency, and security suite', () => {
  it('survives full gateway shutdown & cold restart preserving messages, FTS5 search, pinned chats, encrypted API keys, and 30-min undo tombstones', async () => {
    const dir = makeTmpDir('xingyu-v3-persist-')
    const dbPath = join(dir, 'xingyu-v3.db')
    const vaultPath = join(dir, 'secrets.dpapi.json')
    const secretKey = 'sk-persist-across-restart-abcdef123456'

    // Phase 1: Boot gateway #1, populate data, pin chat, store encrypted key, delete a message into tombstone
    const gw1 = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token: 'persist-tok',
      standaloneMode: true,
      dbPath,
      vaultPath,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })

    const created = await req(gw1.port, gw1.token, '/v1/chats', {
      method: 'POST',
      body: JSON.stringify({ name: '持久化压测群' }),
    })
    const chatId = created.json.id
    await req(gw1.port, gw1.token, `/v1/chats/${chatId}`, {
      method: 'PATCH',
      body: JSON.stringify({ pinned: true }),
    })

    const detail1 = await req(gw1.port, gw1.token, `/v1/chats/${chatId}`)
    const roleId = detail1.json.roles[0].id
    await req(gw1.port, gw1.token, `/v1/chats/${chatId}/roles/${roleId}`, {
      method: 'PATCH',
      body: JSON.stringify({ backendMode: 'api', apiKey: secretKey, systemPrompt: '冷静架构师人设' }),
    })

    // Write 40 memo messages + 1 topic divider
    const msgIds = []
    for (let i = 1; i <= 40; i++) {
      const m = await req(gw1.port, gw1.token, `/v1/chats/${chatId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          clientMessageId: `persist-msg-${i}`,
          text: `第 ${i} 条压测消息：星语 SQLite WAL 持久化检查 keyword_${i}`,
          targetRoleIds: [],
        }),
      })
      expect(m.status).toBe(202)
      msgIds.push(m.json.messageId)
      if (i === 20) {
        const div = await req(gw1.port, gw1.token, `/v1/chats/${chatId}/topic`, {
          method: 'POST',
          body: JSON.stringify({ label: '半程话题分界' }),
        })
        expect(div.status).toBe(201)
      }
    }

    // Soft-delete message #10 into 30-min tombstone before restart
    const del10 = await req(gw1.port, gw1.token, `/v1/chats/${chatId}/messages/${msgIds[9]}`, { method: 'DELETE' })
    expect(del10.status).toBe(200)

    // Shut down gateway #1 cleanly
    await gw1.close()

    // Confirm zero plaintext API key inside SQLite DB or vault file
    expect(readFileSync(dbPath).toString('utf8')).not.toContain(secretKey)
    expect(readFileSync(vaultPath, 'utf8')).not.toContain(secretKey)

    // Phase 2: Cold-boot gateway #2 against the exact same SQLite DB & vault
    const gw2 = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token: 'persist-tok',
      standaloneMode: true,
      dbPath,
      vaultPath,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    cleanups.push(() => gw2.close())

    // Pinned chat still floats first
    const chatsAfter = await req(gw2.port, gw2.token, '/v1/chats')
    expect(chatsAfter.json.chats[0].id).toBe(chatId)
    expect(chatsAfter.json.chats[0].pinned).toBe(true)

    // Role secret & persona survived restart
    const detail2 = await req(gw2.port, gw2.token, `/v1/chats/${chatId}`)
    const roleAfter = detail2.json.roles.find(r => r.id === roleId)
    expect(roleAfter.hasApiKey).toBe(true)
    expect(roleAfter.systemPrompt).toBe('冷静架构师人设')

    // All 39 live messages + 1 topic divider = 40 items survived
    const hist2 = await req(gw2.port, gw2.token, `/v1/chats/${chatId}/messages?afterSeq=0&limit=100`)
    expect(hist2.json.messages.length).toBe(40)
    expect(hist2.json.messages.some(m => m.type === 'topic' && m.content === '半程话题分界')).toBe(true)

    // FTS5 search works immediately after restart and excludes tombstoned msg #10
    const sHit = await req(gw2.port, gw2.token, '/v1/search?q=keyword_35')
    expect(sHit.json.results.length).toBe(1)
    const sMiss = await req(gw2.port, gw2.token, '/v1/search?q=keyword_10')
    expect(sMiss.json.results.length).toBe(0)

    // 30-min tombstone undo STILL works even AFTER a full server restart!!
    const restored = await req(gw2.port, gw2.token, `/v1/chats/${chatId}/messages/${msgIds[9]}/restore`, {
      method: 'POST',
      body: '{}',
    })
    expect(restored.status).toBe(200)
    const sRestored = await req(gw2.port, gw2.token, '/v1/search?q=keyword_10')
    expect(sRestored.json.results.length).toBe(1)
  }, 20_000)

  it('handles 20 concurrent burst writes, idempotency reuse/conflicts, and security/traversal/upload boundaries cleanly', async () => {
    const dir = makeTmpDir('xingyu-v3-sec-')
    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token: 'sec-tok-999',
      standaloneMode: true,
      dbPath: join(dir, 'sec.db'),
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    cleanups.push(() => gw.close())

    // 1. 20 concurrent burst writes against SQLite WAL (zero SQLITE_BUSY!)
    const burst = await Promise.all(
      Array.from({ length: 20 }, (_, i) => req(gw.port, gw.token, '/v1/chats/chat-star-main/messages', {
        method: 'POST',
        body: JSON.stringify({
          clientMessageId: `burst-${i}`,
          text: `并发消息 #${i}`,
          targetRoleIds: [],
        }),
      })),
    )
    expect(burst.every(r => r.status === 202)).toBe(true)

    // 2. Idempotency: identical replay reuses same messageId, mutated payload returns 409
    const replay = await req(gw.port, gw.token, '/v1/chats/chat-star-main/messages', {
      method: 'POST',
      body: JSON.stringify({ clientMessageId: 'burst-0', text: '并发消息 #0', targetRoleIds: [] }),
    })
    expect(replay.status).toBe(202)
    expect(replay.json.messageId).toBe(burst[0].json.messageId)

    const conflict = await req(gw.port, gw.token, '/v1/chats/chat-star-main/messages', {
      method: 'POST',
      body: JSON.stringify({ clientMessageId: 'burst-0', text: '篡改后的正文', targetRoleIds: [] }),
    })
    expect(conflict.status).toBe(409)

    // 3. Auth & Path Traversal & CSRF security boundaries
    expect((await req(gw.port, '', '/v1/chats')).status).toBe(401)
    expect((await req(gw.port, 'wrong-token', '/v1/chats')).status).toBe(401)
    const rawStatus = (rawPath) => new Promise((resolve, reject) => {
      const r = httpRequest({ host: '127.0.0.1', port: gw.port, method: 'GET', path: rawPath }, res => {
        res.resume()
        resolve(res.statusCode)
      })
      r.on('error', reject)
      r.end()
    })
    expect(await rawStatus('/%2e%2e/version.json')).toBe(404)
    expect(await rawStatus('/desktop/%2e%2e/package.json')).toBe(404)
    expect(await rawStatus('/vendor/%2e%2e/app.js')).toBe(404)
    expect(await rawStatus('/nonexistent-secret.json')).toBe(404)

    const badOrigin = await req(gw.port, gw.token, '/v1/chats', {
      method: 'POST',
      headers: { Origin: 'https://attacker.invalid' },
      body: JSON.stringify({ name: 'csrf' }),
    })
    expect(badOrigin.status).toBe(403)

    const lanOrigin = await req(gw.port, gw.token, '/v1/chats', {
      method: 'POST',
      headers: { Origin: 'http://192.168.1.88:19330' },
      body: JSON.stringify({ name: '局域网合法群聊' }),
    })
    expect(lanOrigin.status).toBe(201)

    // 4. Chunked upload boundaries: > 500 MB rejected (413) & incomplete upload rejected (400)
    const tooBig = await req(gw.port, gw.token, '/v1/uploads/init', {
      method: 'POST',
      body: JSON.stringify({ fileName: 'huge.mkv', size: 600 * 1024 * 1024 }),
    })
    expect(tooBig.status).toBe(413)

    const partial = await req(gw.port, gw.token, '/v1/uploads/init', {
      method: 'POST',
      body: JSON.stringify({ fileName: 'cut.bin', size: 1024 }),
    })
    expect(partial.status).toBe(201)
    const prematureComplete = await req(gw.port, gw.token, `/v1/uploads/${partial.json.uploadId}/complete`, {
      method: 'POST',
      body: '{}',
    })
    expect(prematureComplete.status).toBe(400)
    expect(prematureComplete.json?.error?.code).toBe('upload_incomplete')
  }, 15_000)
})
