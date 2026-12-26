import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

const tmpDirs = []
const cleanups = []

function makeTmpDir(prefix = 'xingyu-v3-perf-') {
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

describe('Xingyu v3.8 Long-Chat Performance, beforeSeq Pagination & FTS5 Stress Benchmark', () => {
  it('handles 1,500 messages with lossless tail/beforeSeq pagination and sub-30ms P95 FTS5 search latency', async () => {
    const dir = makeTmpDir()
    const dbPath = join(dir, 'xingyu-perf-1500.db')
    const token = 'perf-secret-tok'

    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    cleanups.push(() => gw.close())

    const created = await apiReq(gw.port, token, '/v1/chats', {
      method: 'POST',
      body: JSON.stringify({ name: '1500条超长压测室' }),
    })
    expect(created.status).toBe(201)
    const chatId = created.json.id

    // Seed 1,500 memo messages directly through the real HTTP POST endpoint in pipelined batches
    const TOTAL = 1500
    const keywords = ['架构蓝图', '量子纠缠', 'SQLite索引', '云顶阵容', '性能压测', '增量同步']
    const tWriteStart = performance.now()
    for (let batch = 0; batch < TOTAL; batch += 50) {
      const promises = []
      for (let i = batch; i < Math.min(TOTAL, batch + 50); i++) {
        const kw = keywords[i % keywords.length]
        promises.push(apiReq(gw.port, token, `/v1/chats/${chatId}/messages`, {
          method: 'POST',
          body: JSON.stringify({
            clientMessageId: `perf-${i + 1}`,
            text: `第 ${i + 1} 条压测消息：主题【${kw}】包含中英文 benchmark token_${i + 1} 用于验证长会话分页与检索性能。`,
            targetRoleIds: [],
          }),
        }))
      }
      const results = await Promise.all(promises)
      for (const r of results) expect(r.status).toBe(202)
    }
    const writeMs = Math.round(performance.now() - tWriteStart)

    // 1. Verify tail=1&limit=80 returns ONLY the newest 80 messages in ascending seq order
    const tailRes = await apiReq(gw.port, token, `/v1/chats/${chatId}/messages?tail=1&limit=80`)
    expect(tailRes.status).toBe(200)
    expect(tailRes.json.messages.length).toBe(80)
    expect(tailRes.json.totalCount).toBe(TOTAL)
    expect(tailRes.json.hasMoreOlder).toBe(true)
    expect(tailRes.json.messages[0].seq).toBe(TOTAL - 79)
    expect(tailRes.json.messages.at(-1).seq).toBe(TOTAL)

    // 2. Walk backward with beforeSeq until reaching seq 1: verify ZERO gaps & ZERO duplicates
    const collectedSeqs = [...tailRes.json.messages.map(m => m.seq)]
    let cursor = tailRes.json.oldestSeq
    let hasMoreOlder = tailRes.json.hasMoreOlder
    let pages = 1
    while (hasMoreOlder) {
      const pageRes = await apiReq(gw.port, token, `/v1/chats/${chatId}/messages?beforeSeq=${cursor}&limit=80`)
      expect(pageRes.status).toBe(200)
      const seqs = pageRes.json.messages.map(m => m.seq)
      for (let k = 1; k < seqs.length; k++) expect(seqs[k]).toBeGreaterThan(seqs[k - 1])
      if (seqs.length) expect(seqs.at(-1)).toBeLessThan(cursor)
      collectedSeqs.unshift(...seqs)
      cursor = pageRes.json.oldestSeq
      hasMoreOlder = pageRes.json.hasMoreOlder
      pages += 1
      expect(pages).toBeLessThanOrEqual(25)
    }
    expect(collectedSeqs.length).toBe(TOTAL)
    expect(new Set(collectedSeqs).size).toBe(TOTAL)
    expect(collectedSeqs[0]).toBe(1)
    expect(collectedSeqs.at(-1)).toBe(TOTAL)

    // 3. Measure 20 FTS5 + CJK hybrid search queries across 1,500 messages -> P95 must be < 30ms!
    const latencies = []
    for (let i = 0; i < 20; i++) {
      const q = i % 2 === 0 ? keywords[i % keywords.length] : `token_${(i + 1) * 70}`
      const t0 = performance.now()
      const sRes = await apiReq(gw.port, token, `/v1/search?q=${encodeURIComponent(q)}&chatId=${chatId}&limit=30`)
      const dt = performance.now() - t0
      expect(sRes.status).toBe(200)
      expect(sRes.json.results.length).toBeGreaterThan(0)
      latencies.push(dt)
    }
    latencies.sort((a, b) => a - b)
    const p50 = latencies[Math.floor(latencies.length * 0.5)]
    const p95 = latencies[Math.floor(latencies.length * 0.95)]
    console.log(`[v3.8 perf benchmark] 1500 msgs write=${writeMs}ms, backwardPages=${pages}, searchP50=${p50.toFixed(2)}ms, searchP95=${p95.toFixed(2)}ms`)
    expect(p95).toBeLessThan(30)
  }, 45_000)
})
