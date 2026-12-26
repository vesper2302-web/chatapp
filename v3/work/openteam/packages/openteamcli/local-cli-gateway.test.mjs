import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMobileGateway, selectReachableLanIps } from './openteam-mobile-gateway.mjs'
import { buildRoleTranscriptPrompt, splitCommandArgs } from './local-cli-runner.mjs'

const cleanups = []
afterEach(async () => {
  for (const fn of cleanups.reverse()) await fn()
  cleanups.length = 0
})

describe('v2 local CLI & multi-backend gateway', () => {
  it('parses custom CLI arg templates and builds multi-role group transcript prompts', () => {
    expect(splitCommandArgs('run --model "deepseek-r1:latest" -p "{prompt}"')).toEqual([
      'run', '--model', 'deepseek-r1:latest', '-p', '{prompt}',
    ])

    const prompt = buildRoleTranscriptPrompt({
      role: { id: 'r2', name: '奈奈', systemPrompt: '你是奈奈。' },
      chatName: '星语三人群聊',
      roles: [
        { id: 'r1', name: '琪琪' },
        { id: 'r2', name: '奈奈' },
        { id: 'r3', name: '深蓝' },
      ],
      messages: [
        { id: 'm1', type: 'user', content: '晚饭吃什么？', status: 'received' },
        { id: 'm2', type: 'assistant', roleId: 'r1', roleName: '琪琪', content: '我推荐拉面！', status: 'received' },
      ],
      userMessage: { id: 'm3', type: 'user', content: '奈奈觉得呢？' },
    })
    expect(prompt).toContain('琪琪：我推荐拉面！')
    expect(prompt).toContain('奈奈觉得呢？')
    expect(prompt).toContain('深蓝')
  })

  it('supports standalone boot, hot-switching web/cli/api per role, sequential relay, new chat, and desktop UI', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xingyu-v2-test-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    const cliCalls = []
    const apiCalls = []
    const mockRunLocalCli = vi.fn(async input => {
      cliCalls.push(input)
      return {
        text: `[CLI:${input.provider}/${input.cliCommand}] 回复收到`,
        provider: `local-cli:${input.cliCommand}`,
        model: input.cliModel || input.cliCommand,
      }
    })
    const mockRunHttpApi = vi.fn(async input => {
      apiCalls.push(input)
      return {
        text: `[API:${input.provider}/${input.apiModel}] 深度分析完成`,
        provider: `api:${input.provider}`,
        model: input.apiModel,
      }
    })

    const gateway = await createMobileGateway({
      port: 0,
      host: '127.0.0.1',
      token: 'v2-test-token',
      standaloneMode: true,
      storePath: join(dir, 'store.json'),
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
      runLocalCli: mockRunLocalCli,
      runHttpApi: mockRunHttpApi,
    })
    cleanups.push(gateway.close)

    const base = `http://127.0.0.1:${gateway.port}`
    const headers = { Authorization: 'Bearer v2-test-token', 'Content-Type': 'application/json' }
    const req = async (path, method = 'GET', body) => {
      const res = await fetch(base + path, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, data: await res.json() }
    }

    // Desktop & mobile static routes
    const deskHtml = await fetch(base + '/desktop/')
    expect(deskHtml.status).toBe(200)
    expect(await deskHtml.text()).toContain('星语桌面端')

    const mobileHtml = await fetch(base + '/')
    expect(mobileHtml.status).toBe(200)
    expect(await mobileHtml.text()).toContain('DeepSeek')

    // Status & backend detection
    const st = await req('/v1/status')
    expect(st.status).toBe(200)
    expect(st.data.standaloneMode).toBe(true)
    expect(st.data.browserReady).toBe(true)

    const detected = await req('/v1/backends/detect')
    expect(detected.status).toBe(200)
    expect(detected.data.tools).toHaveProperty('codex')
    expect(detected.data.tools).toHaveProperty('agy')
    expect(detected.data.tools).toHaveProperty('dsh')
    expect(detected.data.tools).toHaveProperty('ollama')
    expect(detected.data.tools).toHaveProperty('lms')

    // Default seeded chats include main group with GPT, Gemini, DeepSeek, DSH + 3 DM rooms
    const chats = await req('/v1/chats')
    expect(chats.data.chats.length).toBeGreaterThanOrEqual(4)
    const mainChat = await req('/v1/chats/chat-star-main')
    const roles = mainChat.data.roles
    expect(roles.map(r => r.site)).toEqual(['chatgpt', 'gemini', 'deepseek', 'dsh'])

    const [gptRole, geminiRole, deepseekRole, dshRole] = roles
    expect(dshRole).toMatchObject({ name: 'DSH', site: 'dsh', cliCommand: 'dsh', cliModel: 'headless' })

    // Switch GPT -> CLI (codex), Gemini -> CLI (agy), DeepSeek -> HTTP API
    const p1 = await req(`/v1/chats/chat-star-main/roles/${gptRole.id}`, 'PATCH', {
      backendMode: 'cli', cliCommand: 'codex', cliModel: 'gpt-5',
    })
    expect(p1.status).toBe(200)
    expect(p1.data).toMatchObject({ backendMode: 'cli', cliCommand: 'codex', cliModel: 'gpt-5' })

    const p2 = await req(`/v1/chats/chat-star-main/roles/${geminiRole.id}`, 'PATCH', {
      backendMode: 'cli', cliCommand: 'agy',
    })
    expect(p2.status).toBe(200)
    expect(p2.data).toMatchObject({ backendMode: 'cli', cliCommand: 'agy' })

    const p3 = await req(`/v1/chats/chat-star-main/roles/${deepseekRole.id}`, 'PATCH', {
      backendMode: 'api', apiBaseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', apiModel: 'deepseek-chat',
    })
    expect(p3.status).toBe(200)
    expect(p3.data).toMatchObject({ backendMode: 'api', apiModel: 'deepseek-chat', hasApiKey: true })

    // Send a sequential relay message to all 4 roles including DSH
    const sent = await req('/v1/chats/chat-star-main/messages', 'POST', {
      clientMessageId: 'turn-1',
      text: '请四位依次打招呼',
      targetRoleIds: [gptRole.id, geminiRole.id, deepseekRole.id, dshRole.id],
      mode: 'sequential',
    })
    expect(sent.status).toBe(202)

    await vi.waitFor(async () => {
      const hist = await req('/v1/chats/chat-star-main/messages?afterSeq=0&limit=50')
      const replies = hist.data.messages.filter(m => m.type === 'assistant' && m.status === 'received')
      expect(replies).toHaveLength(4)
    }, { timeout: 8000 })

    // Verify sequential context relay: Gemini saw GPT's reply, DeepSeek saw Gemini, DSH saw DeepSeek!
    expect(cliCalls).toHaveLength(3)
    expect(cliCalls[0]).toMatchObject({ provider: 'chatgpt', cliCommand: 'codex' })
    expect(cliCalls[1]).toMatchObject({ provider: 'gemini', cliCommand: 'agy' })
    expect(cliCalls[1].prompt).toContain('[CLI:chatgpt/codex] 回复收到')
    expect(apiCalls).toHaveLength(1)
    expect(apiCalls[0].prompt).toContain('[CLI:gemini/agy] 回复收到')
    expect(cliCalls[2]).toMatchObject({ provider: 'dsh', cliCommand: 'dsh', cliModel: 'headless' })
    expect(cliCalls[2].prompt).toContain('[API:deepseek/deepseek-chat] 深度分析完成')

    // Switch GPT from CLI -> Web mode dynamically and verify persisted
    const switchedToWeb = await req(`/v1/chats/chat-star-main/roles/${gptRole.id}`, 'PATCH', {
      backendMode: 'web',
      siteBinding: { url: 'https://chatgpt.com/g/g-p-demo/project', mode: 'entry' },
    })
    expect(switchedToWeb.status).toBe(200)
    expect(switchedToWeb.data).toMatchObject({
      backendMode: 'web',
      siteBinding: { url: 'https://chatgpt.com/g/g-p-demo/project', mode: 'entry' },
    })

    // Create a brand new chat directly
    const created = await req('/v1/chats', 'POST', { name: '架构评审室' })
    expect(created.status).toBe(201)
    expect(created.data.name).toBe('架构评审室')
  }, 35_000)

  it('exposes /v1/version, filters virtual TUN IPs, validates macOS squircle icon, and broadcasts app.update over WS', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xingyu-v2-upd-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    // Verify Clash TUN (198.18.x) and link-local (169.254.x) are excluded from pairing URLs
    const filtered = selectReachableLanIps({
      Clash: [{ family: 'IPv4', internal: false, address: '198.18.0.1' }],
      LinkLocal: [{ family: 'IPv4', internal: false, address: '169.254.12.34' }],
      Eth: [{ family: 'IPv4', internal: false, address: '192.168.1.11' }],
      ZeroTier: [{ family: 'IPv4', internal: false, address: '10.126.219.87' }],
      Loop: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    })
    expect(filtered).toEqual(['10.126.219.87', '192.168.1.11'])

    // Verify macOS squircle icon is 1024x1024 RGBA (PNG IHDR color type 6)
    const iconBytes = await readFile(fileURLToPath(new URL('./mobile-web/icon-macos.png', import.meta.url)))
    expect(iconBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true)
    expect(iconBytes.readUInt32BE(16)).toBe(1024)
    expect(iconBytes.readUInt32BE(20)).toBe(1024)
    expect(iconBytes[25]).toBe(6)

    const gateway = await createMobileGateway({
      port: 0,
      host: '127.0.0.1',
      token: 'v2-push-token',
      standaloneMode: true,
      storePath: join(dir, 'store.json'),
    })
    cleanups.push(gateway.close)

    const base = `http://127.0.0.1:${gateway.port}`
    const verRes = await fetch(base + '/v1/version')
    expect(verRes.status).toBe(200)
    const ver = await verRes.json()
    expect(ver.version).toBeTruthy()
    expect(ver.buildId).toContain(ver.version)
    expect(ver.hostPlatform).toBe(process.platform)

    const connRes = await fetch(base + '/v1/connection-info', {
      headers: { Authorization: 'Bearer v2-push-token' },
    })
    expect(connRes.status).toBe(200)
    const conn = await connRes.json()
    expect(Array.isArray(conn.desktopLanUrls)).toBe(true)
    expect(conn.lanUrls.some(u => u.includes('198.18.'))).toBe(false)

    // Connect a WS client and confirm auth.ok includes build + POST /v1/updates/notify broadcasts app.update
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/v1/events`)
    cleanups.push(() => { try { ws.close() } catch {} })
    const received = []
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws_timeout')), 5000)
      ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token: 'v2-push-token' })))
      ws.addEventListener('message', ev => {
        const msg = JSON.parse(String(ev.data))
        received.push(msg)
        if (msg.type === 'auth.ok') {
          clearTimeout(timer)
          resolve()
        }
      })
      ws.addEventListener('error', err => { clearTimeout(timer); reject(err) })
    })
    expect(received[0].build?.buildId).toBe(ver.buildId)

    const notifyRes = await fetch(base + '/v1/updates/notify', {
      method: 'POST',
      headers: { Authorization: 'Bearer v2-push-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '同步测试推送' }),
    })
    expect(notifyRes.status).toBe(200)
    const notifyJson = await notifyRes.json()
    expect(notifyJson.ok).toBe(true)
    expect(notifyJson.notifiedPeers).toBe(1)

    await vi.waitFor(() => {
      const pushEvent = received.find(e => e.type === 'app.update')
      expect(pushEvent).toBeTruthy()
      expect(pushEvent.data.message).toBe('同步测试推送')
      expect(pushEvent.data.reloadRequired).toBe(true)
    })
  })
})
