import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'
import { isTransientCliError, runLocalCli } from './local-cli-runner.mjs'

const cleanups = []
afterEach(async () => {
  for (const fn of cleanups.reverse()) await fn()
  cleanups.length = 0
})

describe('Gemini / CLI reply reliability & retry lifecycle', () => {
  it('classifies transient network/eligibility errors vs non-retryable auth/abort errors accurately', () => {
    expect(isTransientCliError('agy 退出码 1: Error: Eligibility check failed: Get "https://www.googleapis.com/oauth2/v2/userinfo": EOF')).toBe(true)
    expect(isTransientCliError('agy 退出码 1: Error: Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF')).toBe(true)
    expect(isTransientCliError('Post "https://play.googleapis.com/log": net/http: TLS handshake timeout')).toBe(true)
    expect(isTransientCliError('connect ECONNRESET 142.250.1.1:443')).toBe(true)
    expect(isTransientCliError('HTTP 503 Service Unavailable')).toBe(true)

    expect(isTransientCliError('已停止生成')).toBe(false)
    expect(isTransientCliError('本机未检测到 agy CLI')).toBe(false)
    expect(isTransientCliError('Error: You are not logged in (401 Unauthorized)')).toBe(false)
    expect(isTransientCliError('Authentication required. Please visit the URL to log in')).toBe(false)
  })

  it('silently retries pre-output transient EOF failures in runLocalCli without surfacing an error', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xingyu-cli-retry-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    const counterFile = join(dir, 'attempts.txt')
    const fakeCli = join(dir, 'fake-agy.mjs')
    await writeFile(fakeCli, `
      import { existsSync, readFileSync, writeFileSync } from 'node:fs'
      const counter = ${JSON.stringify(counterFile)}
      const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) + 1 : 1
      writeFileSync(counter, String(n), 'utf8')
      if (n === 1) {
        process.stderr.write('Error: Eligibility check failed: Get "https://www.googleapis.com/oauth2/v2/userinfo": EOF\\n')
        process.exit(1)
      }
      process.stdout.write('重试成功：这次稳稳收到啦')
    `, 'utf8')

    const chunks = []
    const res = await runLocalCli({
      provider: 'gemini',
      cliCommand: process.execPath,
      cliArgs: `"${fakeCli}" "{prompt}"`,
      prompt: '你好',
      runsDir: join(dir, 'runs'),
      retryDelayMs: 60,
      maxRetries: 2,
      onChunk: c => chunks.push(c),
    })

    expect(res.text).toBe('重试成功：这次稳稳收到啦')
    expect(chunks.join('')).toBe('重试成功：这次稳稳收到啦')
  })

  it('does not retry non-transient auth errors or failures after partial output', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xingyu-cli-noretry-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    const authCounter = join(dir, 'auth-attempts.txt')
    const authCli = join(dir, 'fake-auth-fail.mjs')
    await writeFile(authCli, `
      import { existsSync, readFileSync, writeFileSync } from 'node:fs'
      const counter = ${JSON.stringify(authCounter)}
      const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) + 1 : 1
      writeFileSync(counter, String(n), 'utf8')
      process.stderr.write('Authentication required: 401 Unauthorized\\n')
      process.exit(1)
    `, 'utf8')

    await expect(runLocalCli({
      provider: 'gemini',
      cliCommand: process.execPath,
      cliArgs: `"${authCli}" "{prompt}"`,
      prompt: '你好',
      runsDir: join(dir, 'runs'),
      retryDelayMs: 50,
      maxRetries: 2,
    })).rejects.toThrow(/401 Unauthorized/)

    const { readFile } = await import('node:fs/promises')
    expect(await readFile(authCounter, 'utf8')).toBe('1')
  })

  it('clears failed bubble immediately on retry, emits message.deleted, and deduplicates concurrent retries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xingyu-retry-dedup-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    let callCount = 0
    let releaseRetry
    const retryStarted = new Promise(resolve => { releaseRetry = resolve })
    let resolveSecondRun
    const secondRunGate = new Promise(resolve => { resolveSecondRun = resolve })

    const mockRunLocalCli = vi.fn(async () => {
      callCount += 1
      if (callCount === 1) {
        throw new Error('模拟不可自动恢复的失败')
      }
      releaseRetry()
      await secondRunGate
      return { text: '唯一且干净的重试回复', provider: 'local-cli:agy', model: 'agy' }
    })

    const gateway = await createMobileGateway({
      port: 0,
      host: '127.0.0.1',
      token: 'retry-test-token',
      standaloneMode: true,
      storePath: join(dir, 'store.json'),
      runLocalCli: mockRunLocalCli,
    })
    cleanups.push(gateway.close)

    const base = `http://127.0.0.1:${gateway.port}`
    const headers = { Authorization: 'Bearer retry-test-token', 'Content-Type': 'application/json' }
    const req = async (path, method = 'GET', body) => {
      const res = await fetch(base + path, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, data: await res.json() }
    }

    // Ensure Gemini role in DM uses CLI mode
    await req('/v1/chats/chat-dm-nainai/roles/role-dm-nainai', 'PATCH', {
      backendMode: 'cli',
      cliCommand: 'agy',
    })

    // Connect WebSocket and subscribe to chat-dm-nainai
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/v1/events`)
    cleanups.push(() => { try { ws.close() } catch {} })
    const wsEvents = []
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws_timeout')), 5000)
      ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token: 'retry-test-token' })))
      ws.addEventListener('message', ev => {
        const frame = JSON.parse(String(ev.data))
        wsEvents.push(frame)
        if (frame.type === 'auth.ok') {
          ws.send(JSON.stringify({ type: 'subscribe', chatId: 'chat-dm-nainai', afterEventId: 0 }))
          clearTimeout(timer)
          resolve()
        }
      })
      ws.addEventListener('error', err => { clearTimeout(timer); reject(err) })
    })

    // Send a message -> first attempt fails and produces an error bubble
    const sent = await req('/v1/chats/chat-dm-nainai/messages', 'POST', {
      clientMessageId: 'turn-err-1',
      text: '测试重试逻辑',
      targetRoleIds: ['role-dm-nainai'],
      mode: 'parallel',
    })
    expect(sent.status).toBe(202)

    let failedMsg
    await vi.waitFor(async () => {
      const hist = await req('/v1/chats/chat-dm-nainai/messages?afterSeq=0&limit=50')
      failedMsg = hist.data.messages.find(m => m.type === 'assistant' && m.status === 'error')
      expect(failedMsg).toBeTruthy()
    }, { timeout: 5000 })

    // Trigger retry -> error bubble must disappear IMMEDIATELY (before CLI finishes!)
    const retry1 = await req('/v1/chats/chat-dm-nainai/roles/role-dm-nainai/retry', 'POST', { messageId: failedMsg.id })
    expect(retry1.status).toBe(202)
    expect(retry1.data.deduplicated).toBeUndefined()

    // Immediately trigger a second duplicate retry while first is running
    const retry2 = await req('/v1/chats/chat-dm-nainai/roles/role-dm-nainai/retry', 'POST', { messageId: sent.data.messageId })
    expect(retry2.status).toBe(202)
    expect(retry2.data.deduplicated).toBe(true)

    await retryStarted

    // While retry is STILL running, old failed bubble is ALREADY gone and message.deleted was pushed!
    const midHist = await req('/v1/chats/chat-dm-nainai/messages?afterSeq=0&limit=50')
    expect(midHist.data.messages.some(m => m.id === failedMsg.id)).toBe(false)
    await vi.waitFor(() => {
      expect(wsEvents.some(e => e.type === 'message.deleted' && e.data?.id === failedMsg.id)).toBe(true)
    })

    // Release the retry completion
    resolveSecondRun()

    await vi.waitFor(async () => {
      const finalHist = await req('/v1/chats/chat-dm-nainai/messages?afterSeq=0&limit=50')
      const replies = finalHist.data.messages.filter(m => m.type === 'assistant' && m.status === 'received')
      expect(replies).toHaveLength(1)
      expect(replies[0].content).toBe('唯一且干净的重试回复')
    })

    // Give a brief moment and confirm NO duplicate second reply was ever spawned
    await new Promise(r => setTimeout(r, 150))
    expect(callCount).toBe(2)
  }, 15_000)
})
