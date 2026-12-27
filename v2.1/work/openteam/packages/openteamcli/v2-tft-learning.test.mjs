import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

describe('Xingyu v3.25 TFT Post-Game Self-Learning Review & Evolution Loop', () => {
  const dirs = []
  const procs = []

  afterEach(() => {
    for (const p of procs.splice(0)) { try { p.kill() } catch {} }
    for (const d of dirs.splice(0)) { try { rmSync(d, { recursive: true, force: true }) } catch {} }
  })

  it('persists match reviews, deduplicates and reinforces learned rules, injects evolution header into playbook, and supports pruning', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-tft-mem-'))
    dirs.push(tmpDir)
    const mcpScript = fileURLToPath(new URL('./xingyu-live-mcp.mjs', import.meta.url))

    const spawnClient = () => {
      const child = spawn(process.execPath, [mcpScript], {
        env: { ...process.env, XINGYU_TFT_MEMORY_DIR: tmpDir },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      procs.push(child)
      const rl = createInterface({ input: child.stdout })
      const pending = new Map()
      rl.on('line', line => {
        try {
          const msg = JSON.parse(line)
          if (msg.id && pending.has(msg.id)) {
            const fn = pending.get(msg.id)
            pending.delete(msg.id)
            fn(msg)
          }
        } catch {}
      })
      let rpcId = 0
      const rpc = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++rpcId
        const t = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 5000)
        pending.set(id, (res) => { clearTimeout(t); resolve(res) })
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      })
      return { child, rpc }
    }

    const c1 = spawnClient()
    await c1.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })

    // Record Match #1 (7th place)
    const rev1 = await c1.rpc('tools/call', {
      name: 'xingyu_record_tft_review',
      arguments: {
        placement: 7,
        finalStage: '4-3',
        compName: '贝蕾亚重装战士',
        augments: ['潘朵拉的装备 II', '英勇福袋+', '吾弓听命于您'],
        keyCarries: ['2星贝蕾亚(饮血+无尽+红霸符)'],
        whatWorked: ['前期稳住65金币经济'],
        mistakes: ['备战倒计时最后6秒才拖棋子导致开战弹回', '4-2锁血拉8晚了一拍'],
        optimizations: [
          { category: 'operation', rule: '拖装备前必须先将鼠标悬停到装备图标上再拖拽，防止被游戏吞掉' },
          { category: 'operation', rule: '备战倒计时剩余8秒前必须完成上阵与穿装，绝不卡最后6秒操作' },
          { category: 'strategy', rule: '4-2 血量低于35时果断花钱和用复制器保血吃前四' },
        ],
        userFeedback: '装备怎么都没穿上去？',
      },
    })
    expect(rev1.result.isError).not.toBe(true)
    expect(rev1.result.structuredContent.matchNumber).toBe(1)
    expect(rev1.result.structuredContent.stats).toMatchObject({ totalGames: 1, avgPlacement: 7, top4Rate: 0, winRate: 0 })
    expect(rev1.result.structuredContent.lessonsAdded).toBe(3)

    // Record Match #2 (2nd place, reinforcing one existing rule + adding a new preference)
    const rev2 = await c1.rpc('tools/call', {
      name: 'xingyu_record_tft_review',
      arguments: {
        placement: 2,
        finalStage: '6-2',
        compName: '4重装五费九五',
        augments: ['来个好伙计！', '奢侈品订购', '珠光莲花'],
        whatWorked: ['3星蕾欧娜前排连胜滚经济'],
        mistakes: ['决赛圈没提前对位躲群控'],
        optimizations: [
          '拖装备前必须先将鼠标悬停到装备图标上再拖拽，防止被游戏吞掉',
          { category: 'user_preference', rule: 'Qian 喜欢每回合关键节点收到简短实时战报并随时语音微调' },
        ],
      },
    })
    expect(rev2.result.structuredContent.matchNumber).toBe(2)
    expect(rev2.result.structuredContent.stats).toMatchObject({ totalGames: 2, avgPlacement: 4.5, top4Rate: 50, winRate: 0, recentPlacements: [7, 2] })
    expect(rev2.result.structuredContent.lessonsReinforced).toBe(1)
    expect(rev2.result.structuredContent.lessonsAdded).toBe(1)
    c1.child.kill()

    // Restart MCP process cleanly -> verify full persistence across restarts!
    const c2 = spawnClient()
    await c2.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test2', version: '1.0' } })

    const pb = await c2.rpc('tools/call', { name: 'xingyu_get_tft_playbook', arguments: {} })
    const pbText = pb.result.content[0].text
    expect(pbText).toContain('实战自进化经验库与生涯战绩')
    expect(pbText).toContain('共复盘 **2** 局')
    expect(pbText).toContain('平均名次 **#4.5**')
    expect(pbText).toContain('重复验证 ×2')
    expect(pbText).toContain('4重装五费九五')
    expect(pbText).toContain('Qian 喜欢每回合关键节点')

    // Test manual add + prune
    const addRes = await c2.rpc('tools/call', {
      name: 'xingyu_manage_tft_lessons',
      arguments: { action: 'add', category: 'strategy', rule: '临时过时测试规则' },
    })
    expect(addRes.result.structuredContent.added).toBe(1)
    const pruneRes = await c2.rpc('tools/call', {
      name: 'xingyu_manage_tft_lessons',
      arguments: { action: 'prune', keyword: '临时过时测试规则' },
    })
    expect(pruneRes.result.structuredContent.removed).toBe(1)
    expect(pruneRes.result.structuredContent.remaining).toBe(4)
  })

  it('waits a natural 1.2-2.2s human-like delay before accepting ready-check instead of instant sub-300ms accept', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-tft-accept-'))
    dirs.push(tmpDir)
    const mcpScript = fileURLToPath(new URL('./xingyu-live-mcp.mjs', import.meta.url))

    let popupShownAt = 0
    let acceptedAt = 0
    let phase = 'ReadyCheck'
    let playerResponse = 'None'

    const mockLcu = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json')
      if (req.method === 'GET' && req.url === '/lol-matchmaking/v1/ready-check') {
        if (!popupShownAt) popupShownAt = Date.now()
        res.end(JSON.stringify({
          state: phase === 'ReadyCheck' ? 'InProgress' : 'Invalid',
          playerResponse,
          timer: (Date.now() - popupShownAt) / 1000,
        }))
        return
      }
      if (req.method === 'POST' && req.url === '/lol-matchmaking/v1/ready-check/accept') {
        acceptedAt = Date.now()
        playerResponse = 'Accepted'
        phase = 'GameStart'
        res.statusCode = 204
        res.end()
        return
      }
      if (req.method === 'GET' && req.url === '/lol-gameflow/v1/gameflow-phase') {
        res.end(JSON.stringify(phase))
        return
      }
      res.statusCode = 404
      res.end('{}')
    })
    await new Promise(resolve => mockLcu.listen(0, '127.0.0.1', resolve))
    const lcuPort = mockLcu.address().port

    try {
      const child = spawn(process.execPath, [mcpScript], {
        env: {
          ...process.env,
          XINGYU_TFT_MEMORY_DIR: tmpDir,
          XINGYU_LCU_URL: `http://127.0.0.1:${lcuPort}`,
          XINGYU_LCU_TOKEN: 'mock-lcu-token',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      procs.push(child)
      const rl = createInterface({ input: child.stdout })
      const pending = new Map()
      rl.on('line', line => {
        try {
          const msg = JSON.parse(line)
          if (msg.id && pending.has(msg.id)) {
            const fn = pending.get(msg.id)
            pending.delete(msg.id)
            fn(msg)
          }
        } catch {}
      })
      let rpcId = 0
      const rpc = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++rpcId
        const t = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 8000)
        pending.set(id, (res) => { clearTimeout(t); resolve(res) })
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      })

      await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test-accept', version: '1.0' } })
      const res = await rpc('tools/call', {
        name: 'xingyu_wait_and_accept_match',
        arguments: { timeoutSec: 10, pollMs: 120 },
      })
      expect(res.result.isError).not.toBe(true)
      const data = res.result.structuredContent
      expect(data.ok).toBe(true)
      expect(data.acceptedCount).toBe(1)
      expect(data.phase).toBe('GameStart')
      // Verify default natural 1.2s ~ 2.2s delay (never instant sub-300ms!)
      const actualWait = acceptedAt - popupShownAt
      expect(actualWait).toBeGreaterThanOrEqual(1150)
      expect(actualWait).toBeLessThanOrEqual(2700)
      expect(data.waitedBeforeAcceptMs).toBeGreaterThanOrEqual(1150)
      expect(res.result.content[0].text).toContain('自然等待')
    } finally {
      await new Promise(resolve => mockLcu.close(resolve))
    }
  })
})
