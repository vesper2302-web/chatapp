import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

const tmpDirs = []
const cleanups = []

function makeTmpDir(prefix = 'xingyu-v3-imp-') {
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

describe('Xingyu v3.11 JSON Chat Export/Import Round-Trip & Validation', () => {
  it('losslessly round-trips chat metadata, personas, topic dividers, stars, telemetry, FTS5 search, and survives SQLite restart', async () => {
    const dir = makeTmpDir()
    const dbPath = join(dir, 'xingyu-imp.db')
    const token = 'imp-secret-tok'

    const startGw = async () => createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      runLocalCli: async () => ({
        text: '深度复盘结论：星语 v3 导入导出闭环保证数据主权完全可控。',
        provider: 'mock-cli',
        model: 'gpt-5-mock',
      }),
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })

    const gw1 = await startGw()
    cleanups.push(() => gw1.close())

    // 1. Build a rich source chat with custom persona, AI reply, star, and topic divider
    const created = await apiReq(gw1.port, token, '/v1/chats', {
      method: 'POST',
      body: JSON.stringify({ name: '归档迁移原会话' }),
    })
    const srcId = created.json.id
    const srcRoleId = (await apiReq(gw1.port, token, `/v1/chats/${srcId}`)).json.roles[0].id
    await apiReq(gw1.port, token, `/v1/chats/${srcId}/roles/${srcRoleId}`, {
      method: 'PATCH',
      body: JSON.stringify({ backendMode: 'cli', cliCommand: 'codex', systemPrompt: '你是严谨的数据归档专家。' }),
    })
    await apiReq(gw1.port, token, `/v1/chats/${srcId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ clientMessageId: 'imp-u1', text: '请给出数据主权复盘结论', targetRoleIds: [srcRoleId] }),
    })

    let aiReply = null
    for (let i = 0; i < 40; i++) {
      const h = await apiReq(gw1.port, token, `/v1/chats/${srcId}/messages?afterSeq=0&limit=20`)
      aiReply = h.json.messages.find(m => m.type === 'assistant' && m.status === 'received')
      if (aiReply) break
      await new Promise(r => setTimeout(r, 60))
    }
    expect(aiReply).toBeTruthy()
    await apiReq(gw1.port, token, `/v1/chats/${srcId}/messages/${aiReply.id}/star`, { method: 'POST', body: '{}' })
    await apiReq(gw1.port, token, `/v1/chats/${srcId}/topic`, { method: 'POST', body: JSON.stringify({ label: '阶段归档分隔线' }) })

    // 2. Export as JSON
    const exp = await apiReq(gw1.port, token, `/v1/chats/${srcId}/export?format=json`)
    expect(exp.status).toBe(200)
    expect(exp.json.version).toBe(3)
    expect(exp.json.roles[0].systemPrompt).toBe('你是严谨的数据归档专家。')
    expect(exp.json.messages.length).toBe(3)

    // 3. Import into a brand-new chat with custom name override + inject fake apiKey to verify stripping!
    const poisonedExport = structuredClone(exp.json)
    poisonedExport.roles[0].apiKey = 'sk-malicious-injected-key'
    const imp = await apiReq(gw1.port, token, '/v1/chats/import', {
      method: 'POST',
      body: JSON.stringify({ name: '迁移恢复后的会话', data: poisonedExport }),
    })
    expect(imp.status).toBe(201)
    expect(imp.json.ok).toBe(true)
    expect(imp.json.name).toBe('迁移恢复后的会话')
    expect(imp.json.importedMessageCount).toBe(3)
    expect(imp.json.starredCount).toBe(1)
    const impId = imp.json.id
    expect(impId).not.toBe(srcId)

    // 4. Verify imported chat roles, messages, bookmarks, FTS5 search, and stripped apiKey!
    const impDetail = await apiReq(gw1.port, token, `/v1/chats/${impId}`)
    expect(impDetail.json.roles[0].systemPrompt).toBe('你是严谨的数据归档专家。')
    expect(impDetail.json.roles[0].hasApiKey).toBe(false)

    const impHist = await apiReq(gw1.port, token, `/v1/chats/${impId}/messages?afterSeq=0&limit=20`)
    expect(impHist.json.messages.length).toBe(3)
    expect(impHist.json.messages.map(m => m.type)).toEqual(['user', 'assistant', 'topic'])
    const impAi = impHist.json.messages[1]
    expect(impAi.starred).toBe(true)
    expect(impAi.elapsedMs).toBeGreaterThan(0)
    expect(impAi.charCount).toBeGreaterThan(0)
    expect(impHist.json.messages[2].content).toBe('阶段归档分隔线')

    // Starred imported message appears in /v1/bookmarks for impId
    const bm = await apiReq(gw1.port, token, `/v1/bookmarks?chatId=${impId}`)
    expect(bm.json.bookmarks.length).toBe(1)

    // FTS5 search finds imported content immediately
    const search = await apiReq(gw1.port, token, `/v1/search?q=${encodeURIComponent('数据主权')}&chatId=${impId}`)
    expect(search.json.results.length).toBeGreaterThanOrEqual(1)

    // 5. Cold restart SQLite and verify imported chat persists
    await gw1.close()
    const gw2 = await startGw()
    cleanups.push(() => gw2.close())
    const histRestart = await apiReq(gw2.port, token, `/v1/chats/${impId}/messages?afterSeq=0&limit=20`)
    expect(histRestart.json.messages.length).toBe(3)
    expect(histRestart.json.messages[1].starred).toBe(true)
  }, 25_000)

  it('rejects malformed, non-object, or corrupt JSON import payloads with 400', async () => {
    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token: 'imp-val-tok',
      standaloneMode: true,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    cleanups.push(() => gw.close())

    const rBadJson = await fetch(`http://127.0.0.1:${gw.port}/v1/chats/import`, {
      method: 'POST',
      headers: { Authorization: 'Bearer imp-val-tok', 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    })
    expect(rBadJson.status).toBe(400)

    const rNoMsgs = await apiReq(gw.port, 'imp-val-tok', '/v1/chats/import', {
      method: 'POST',
      body: JSON.stringify({ chat: { name: '空壳' } }),
    })
    expect(rNoMsgs.status).toBe(400)

    const rCorruptRow = await apiReq(gw.port, 'imp-val-tok', '/v1/chats/import', {
      method: 'POST',
      body: JSON.stringify({ chat: { name: '坏行' }, messages: ['not-an-object'] }),
    })
    expect(rCorruptRow.status).toBe(400)
  })
})
