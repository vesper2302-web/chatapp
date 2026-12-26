import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

const tmpDirs = []
const cleanups = []

function makeTmpDir(prefix = 'xingyu-v3-rec-') {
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

describe('Xingyu v3.9 Crash Recovery, Auto-Resume & Voice Graceful Degradation', () => {
  it('converts mid-flight interrupted replies into recoverable error bubbles on cold restart and deduplicates concurrent retries', async () => {
    const dir = makeTmpDir()
    const dbPath = join(dir, 'xingyu-crash-safe.db')
    const token = 'rec-safe-tok'

    let cliStartedResolve = null
    const cliStarted = new Promise(r => { cliStartedResolve = r })

    // 1. Start gateway #1 with a hanging CLI that never finishes before shutdown
    const gw1 = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      runLocalCli: async ({ signal }) => {
        cliStartedResolve?.()
        await new Promise((_res, rej) => {
          signal?.addEventListener('abort', () => rej(new Error('aborted')), { once: true })
        })
        return { text: 'unreachable' }
      },
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })

    const created = await apiReq(gw1.port, token, '/v1/chats', {
      method: 'POST',
      body: JSON.stringify({ name: '崩溃恢复验证' }),
    })
    const chatId = created.json.id
    const roleId = (await apiReq(gw1.port, token, `/v1/chats/${chatId}`)).json.roles[0].id
    await apiReq(gw1.port, token, `/v1/chats/${chatId}/roles/${roleId}`, {
      method: 'PATCH',
      body: JSON.stringify({ backendMode: 'cli', cliCommand: 'codex' }),
    })

    const posted = await apiReq(gw1.port, token, `/v1/chats/${chatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ clientMessageId: 'crash-u1', text: '正在生成中突然断电', targetRoleIds: [roleId] }),
    })
    expect(posted.status).toBe(202)
    await cliStarted
    // Give pending row write a tick, then abruptly close gateway #1 (simulating crash/restart)
    await new Promise(r => setTimeout(r, 80))
    await gw1.close()

    // 2. Cold-restart gateway #2 in safe mode (autoResumeInterrupted: false)
    let retryExecCount = 0
    const gw2 = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      runLocalCli: async () => {
        retryExecCount += 1
        await new Promise(r => setTimeout(r, 120))
        return { text: '重启后手动重试成功恢复！', provider: 'mock-cli', model: 'v3.9' }
      },
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    cleanups.push(() => gw2.close())

    const detailAfter = await apiReq(gw2.port, token, `/v1/chats/${chatId}`)
    expect(detailAfter.json.roles[0].state).not.toBe('thinking')

    const histAfter = await apiReq(gw2.port, token, `/v1/chats/${chatId}/messages?afterSeq=0&limit=50`)
    const interruptedBubble = histAfter.json.messages.find(m => m.type === 'assistant' && m.status === 'error')
    expect(interruptedBubble).toBeTruthy()
    expect(interruptedBubble.content).toContain('重启被中断')

    // 3. Fire two concurrent retries for the interrupted bubble -> second must deduplicate!
    const [r1, r2] = await Promise.all([
      apiReq(gw2.port, token, `/v1/chats/${chatId}/roles/${roleId}/retry`, {
        method: 'POST',
        body: JSON.stringify({ messageId: interruptedBubble.id }),
      }),
      apiReq(gw2.port, token, `/v1/chats/${chatId}/roles/${roleId}/retry`, {
        method: 'POST',
        body: JSON.stringify({ messageId: interruptedBubble.id }),
      }),
    ])
    expect(r1.status).toBe(202)
    expect(r2.status).toBe(202)

    let recovered = null
    for (let i = 0; i < 40; i++) {
      const h = await apiReq(gw2.port, token, `/v1/chats/${chatId}/messages?afterSeq=0&limit=50`)
      recovered = h.json.messages.find(m => m.type === 'assistant' && m.status === 'received')
      if (recovered) break
      await new Promise(r => setTimeout(r, 60))
    }
    expect(recovered?.content).toBe('重启后手动重试成功恢复！')
    expect(retryExecCount).toBe(1)

    // 4. Verify inline edit + editedAt persistence + TTS graceful handling on empty/symbol message
    const editRes = await apiReq(gw2.port, token, `/v1/chats/${chatId}/messages/${posted.json.messageId}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: '编辑后的问题：请再确认一次', rerun: false }),
    })
    expect(editRes.status).toBe(200)
    expect(editRes.json.message.editedAt).toBeGreaterThan(0)

    const symMsg = await apiReq(gw2.port, token, `/v1/chats/${chatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ clientMessageId: 'sym-1', text: '!!!', targetRoleIds: [] }),
    })
    const ttsRes = await apiReq(gw2.port, token, `/v1/chats/${chatId}/messages/${symMsg.json.messageId}/tts`, {
      method: 'POST',
      body: '{}',
    })
    expect(ttsRes.status).toBeGreaterThanOrEqual(400)
    expect(ttsRes.status).toBeLessThan(600)
  }, 25_000)

  it('automatically resumes interrupted replies on cold restart when autoResumeInterrupted is enabled', async () => {
    const dir = makeTmpDir()
    const dbPath = join(dir, 'xingyu-auto-resume.db')
    const token = 'rec-auto-tok'

    let startedResolve = null
    const started = new Promise(r => { startedResolve = r })

    const gw1 = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      runLocalCli: async ({ signal }) => {
        startedResolve?.()
        await new Promise((_res, rej) => {
          signal?.addEventListener('abort', () => rej(new Error('aborted')), { once: true })
        })
        return { text: 'never' }
      },
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })

    const created = await apiReq(gw1.port, token, '/v1/chats', {
      method: 'POST',
      body: JSON.stringify({ name: '自动续跑验证' }),
    })
    const chatId = created.json.id
    const roleId = (await apiReq(gw1.port, token, `/v1/chats/${chatId}`)).json.roles[0].id
    await apiReq(gw1.port, token, `/v1/chats/${chatId}/roles/${roleId}`, {
      method: 'PATCH',
      body: JSON.stringify({ backendMode: 'cli', cliCommand: 'codex' }),
    })
    await apiReq(gw1.port, token, `/v1/chats/${chatId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ clientMessageId: 'auto-u1', text: '断电后请自动续跑这条回答', targetRoleIds: [roleId] }),
    })
    await started
    await new Promise(r => setTimeout(r, 80))
    await gw1.close()

    // Cold restart with autoResumeInterrupted: true
    const gw2 = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      autoResumeInterrupted: true,
      runLocalCli: async ({ prompt }) => {
        expect(prompt).toContain('断电后请自动续跑这条回答')
        return { text: '自动续跑成功交付！', provider: 'mock-cli', model: 'v3.9' }
      },
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    cleanups.push(() => gw2.close())

    let autoReply = null
    for (let i = 0; i < 40; i++) {
      const hist = await apiReq(gw2.port, token, `/v1/chats/${chatId}/messages?afterSeq=0&limit=50`)
      autoReply = hist.json.messages.find(m => m.type === 'assistant' && m.status === 'received')
      if (autoReply) break
      await new Promise(r => setTimeout(r, 80))
    }
    expect(autoReply?.content).toBe('自动续跑成功交付！')
  }, 25_000)
})
