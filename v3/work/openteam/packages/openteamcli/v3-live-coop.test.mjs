import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.24 Live Co-op Channel (Mid-Run Real-Time Steering & Progress Bubbles)', () => {
  const dirs = []
  const gateways = []
  const procs = []

  afterEach(async () => {
    for (const p of procs.splice(0)) {
      try { p.kill() } catch {}
    }
    for (const gw of gateways.splice(0)) {
      try { await gw.close() } catch {}
    }
    for (const d of dirs.splice(0)) {
      try { rmSync(d, { recursive: true, force: true }) } catch {}
    }
  })

  it('delivers mid-run user commands to live inbox without aborting active run and streams real-time assistant updates via xingyu-live MCP', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-v3-live-'))
    dirs.push(tmpDir)
    const token = 'live-coop-token-2026'

    let finishRun = null
    let aborted = false
    const runStarted = new Promise(resolve => {
      finishRun = resolve
    })
    let releaseCli = null
    const cliGate = new Promise(resolve => {
      releaseCli = resolve
    })

    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath: join(tmpDir, 'xingyu.db'),
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
      runLocalCli: async ({ signal }) => {
        finishRun()
        signal?.addEventListener('abort', () => { aborted = true })
        await cliGate
        return { text: '本局云顶之弈圆满吃鸡，最终阵容 6 法师 3 星丽桑卓！', provider: 'local-cli:agy', model: 'gemini' }
      },
    })
    gateways.push(gw)

    const base = `http://127.0.0.1:${gw.port}`
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

    const detail = await fetch(`${base}/v1/chats/chat-star-main`, { headers }).then(r => r.json())
    const gemini = detail.roles.find(r => r.name.includes('Gemini'))
    await fetch(`${base}/v1/chats/chat-star-main/roles/${encodeURIComponent(gemini.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ backendMode: 'cli', cliCommand: 'agy' }),
    })

    // 1. Start a long-running TFT session
    const rStart = await fetch(`${base}/v1/chats/chat-star-main/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientMessageId: 'tft-start-1',
        text: '帮我打一把云顶之弈',
        targetRoleIds: [gemini.id],
        mode: 'sequential',
      }),
    })
    expect(rStart.status).toBe(202)
    await runStarted

    // 2. Spawn the real xingyu-live-mcp.mjs stdio MCP server connected to this gateway
    const mcpScript = fileURLToPath(new URL('./xingyu-live-mcp.mjs', import.meta.url))
    const child = spawn(process.execPath, [mcpScript], {
      env: { ...process.env, XINGYU_LIVE_URL: base, XINGYU_LIVE_TOKEN: token },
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

    const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    expect(init.result.serverInfo.name).toBe('xingyu-live')
    const tools = await rpc('tools/list')
    expect(tools.result.tools.map(t => t.name)).toEqual([
      'xingyu_post_update',
      'xingyu_check_user_messages',
      'xingyu_wait_and_accept_match',
      'xingyu_get_tft_playbook',
      'xingyu_record_tft_review',
      'xingyu_manage_tft_lessons',
    ])

    // Verify TFT playbook tool returns distilled Bilibili + live patch curriculum
    const pb = await rpc('tools/call', { name: 'xingyu_get_tft_playbook', arguments: { section: '经济' } })
    expect(pb.result.content[0].text).toContain('50 金币吃满利息')
    const pbFull = await rpc('tools/call', { name: 'xingyu_get_tft_playbook', arguments: {} })
    expect(pbFull.result.content[0].text).toContain('BV1VjLL6rEU7')
    expect(pbFull.result.content[0].text).toContain('BV1Z9Y9zDEm8')
    expect(pbFull.result.content[0].text).toContain('xingyu_wait_and_accept_match')

    // 3. Agent posts a real-time mid-game progress bubble (activates liveCoopActive!)
    const up1 = await rpc('tools/call', { name: 'xingyu_post_update', arguments: { text: '2-1 刚选了潘朵拉的装备，准备走法师连胜！' } })
    expect(up1.result.isError).not.toBe(true)

    // Verify bubble is immediately visible in chat while Gemini is STILL thinking
    const midMsgs = await fetch(`${base}/v1/chats/chat-star-main/messages`, { headers }).then(r => r.json())
    expect(midMsgs.messages.some(m => m.liveUpdate && m.content.includes('潘朵拉的装备'))).toBe(true)

    // 4. User sends a mid-game steering command -> MUST route to liveInbox WITHOUT aborting active run!
    const rSteer = await fetch(`${base}/v1/chats/chat-star-main/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientMessageId: 'tft-steer-1',
        text: '别D牌了，先存50块吃利息，装备合鬼书给丽桑卓',
        targetRoleIds: [gemini.id],
        mode: 'sequential',
      }),
    })
    expect(rSteer.status).toBe(202)
    await new Promise(r => setTimeout(r, 150))
    expect(aborted).toBe(false)

    // 5. Agent polls xingyu_check_user_messages -> receives user's exact mid-game command!
    const inbox1 = await rpc('tools/call', { name: 'xingyu_check_user_messages', arguments: {} })
    expect(inbox1.result.structuredContent.count).toBe(1)
    expect(inbox1.result.structuredContent.messages[0].text).toContain('存50块吃利息')

    // Second poll should now be empty (drained cleanly)
    const inbox2 = await rpc('tools/call', { name: 'xingyu_check_user_messages', arguments: {} })
    expect(inbox2.result.structuredContent.count).toBe(0)

    // 6. Finish the match and confirm final summary also arrives cleanly
    releaseCli()
    await new Promise(r => setTimeout(r, 250))
    const finalMsgs = await fetch(`${base}/v1/chats/chat-star-main/messages`, { headers }).then(r => r.json())
    expect(finalMsgs.messages.some(m => m.content.includes('圆满吃鸡'))).toBe(true)
    expect(aborted).toBe(false)
  })
})
