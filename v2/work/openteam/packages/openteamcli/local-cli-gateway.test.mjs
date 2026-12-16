import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'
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

    // Default seeded chats include main group with GPT, Gemini, DeepSeek, DSH + 4 DM rooms
    const chats = await req('/v1/chats')
    expect(chats.data.chats.length).toBeGreaterThanOrEqual(5)
    expect(chats.data.chats.some(c => c.id === 'chat-dm-dsh')).toBe(true)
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
    })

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
  })
})
