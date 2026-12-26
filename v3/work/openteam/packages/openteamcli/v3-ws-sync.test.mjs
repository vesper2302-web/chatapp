import { mkdtempSync, rmSync } from 'node:fs'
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

function connectWs(port, token, chatId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/events`)
    const events = []
    const timer = setTimeout(() => reject(new Error('ws_connect_timeout')), 5000)
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token })))
    ws.addEventListener('message', ev => {
      const frame = JSON.parse(String(ev.data))
      events.push(frame)
      if (frame.type === 'auth.ok') {
        ws.send(JSON.stringify({ type: 'subscribe', chatId, afterEventId: 0 }))
        clearTimeout(timer)
        resolve({
          ws,
          events,
          waitFor: (pred, timeoutMs = 4000) => new Promise((res, rej) => {
            const existing = events.find(pred)
            if (existing) return res(existing)
            const t = setTimeout(() => rej(new Error('ws_wait_timeout')), timeoutMs)
            const onMsg = e => {
              const f = JSON.parse(String(e.data))
              if (pred(f)) {
                clearTimeout(t)
                ws.removeEventListener('message', onMsg)
                res(f)
              }
            }
            ws.addEventListener('message', onMsg)
          }),
        })
      }
    })
    ws.addEventListener('error', err => { clearTimeout(timer); reject(err) })
  })
}

async function req(port, token, path, opts = {}) {
  const headers = { Authorization: `Bearer ${token}`, ...(opts.headers || {}) }
  if (opts.body && typeof opts.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { ...opts, headers })
  return { status: res.status, json: await res.json().catch(() => null) }
}

describe('Xingyu v3 multi-device WebSocket real-time sync & incremental rev delta', () => {
  it('syncs messages, topic dividers, deletes, 30-min restores, chat renames, app.update broadcasts, and offline rev catch-up across Desktop & Mobile clients', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xingyu-v3-ws-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token: 'ws-sync-tok',
      standaloneMode: true,
      dbPath: join(dir, 'ws-sync.db'),
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    cleanups.push(() => gw.close())

    // Connect two simultaneous devices: Device A (Desktop) & Device B (Mobile)
    const devA = await connectWs(gw.port, gw.token, 'chat-star-main')
    const devB = await connectWs(gw.port, gw.token, 'chat-star-main')
    cleanups.push(() => { try { devA.ws.close() } catch {}; try { devB.ws.close() } catch {} })

    // Give subscribe frames a brief tick to attach
    await new Promise(r => setTimeout(r, 80))

    // 1. Device A sends a memo message -> Device B receives live message.created
    const sent = await req(gw.port, gw.token, '/v1/chats/chat-star-main/messages', {
      method: 'POST',
      body: JSON.stringify({ clientMessageId: 'sync-1', text: '桌面端发出的实时同步消息', targetRoleIds: [] }),
    })
    expect(sent.status).toBe(202)
    const createdOnB = await devB.waitFor(e => e.type === 'message.created' && e.data?.id === sent.json.messageId)
    expect(createdOnB.data.content).toBe('桌面端发出的实时同步消息')

    // 2. Device A inserts a 「新话题」 divider -> Device B receives topic event live
    const topicRes = await req(gw.port, gw.token, '/v1/chats/chat-star-main/topic', {
      method: 'POST',
      body: JSON.stringify({ label: '实时同步新话题' }),
    })
    const topicOnB = await devB.waitFor(e => e.type === 'message.created' && e.data?.type === 'topic')
    expect(topicOnB.data.content).toBe('实时同步新话题')

    // 3. Device A deletes the memo message -> Device B receives message.deleted, then A restores -> B receives it back!
    await req(gw.port, gw.token, `/v1/chats/chat-star-main/messages/${sent.json.messageId}`, { method: 'DELETE' })
    const delOnB = await devB.waitFor(e => e.type === 'message.deleted' && e.data?.id === sent.json.messageId)
    expect(delOnB.data.id).toBe(sent.json.messageId)

    const restoreRes = await req(gw.port, gw.token, `/v1/chats/chat-star-main/messages/${sent.json.messageId}/restore`, {
      method: 'POST', body: '{}',
    })
    expect(restoreRes.status).toBe(200)
    await devB.waitFor(e => e.type === 'message.created' && e.data?.id === sent.json.messageId && e.eventId > delOnB.eventId)

    // 4. Device A renames chat -> Device B receives chat.updated
    await req(gw.port, gw.token, '/v1/chats/chat-star-main', {
      method: 'PATCH', body: JSON.stringify({ name: '星语 v3 同步群' }),
    })
    const renamedOnB = await devB.waitFor(e => e.type === 'chat.updated' && e.data?.name === '星语 v3 同步群')
    expect(renamedOnB.data.name).toBe('星语 v3 同步群')

    // 5. Broadcast app.update reaches BOTH connected clients
    const notifyRes = await req(gw.port, gw.token, '/v1/updates/notify', {
      method: 'POST', body: JSON.stringify({ message: '星语 v3.4 热推测试' }),
    })
    expect(notifyRes.status).toBe(200)
    expect(notifyRes.json.notifiedPeers).toBe(2)
    await devA.waitFor(e => e.type === 'app.update' && e.data?.message === '星语 v3.4 热推测试')
    await devB.waitFor(e => e.type === 'app.update' && e.data?.message === '星语 v3.4 热推测试')

    // 6. Device B goes offline, misses 3 writes + 1 delete, then catches up with GET /v1/sync?sinceRev=<anchor>
    const baseline = await req(gw.port, gw.token, '/v1/sync?sinceRev=0')
    const anchorRev = baseline.json.rev
    devB.ws.close()

    const m1 = await req(gw.port, gw.token, '/v1/chats/chat-star-main/messages', {
      method: 'POST', body: JSON.stringify({ clientMessageId: 'off-1', text: '离线期间消息一', targetRoleIds: [] }),
    })
    const m2 = await req(gw.port, gw.token, '/v1/chats/chat-star-main/messages', {
      method: 'POST', body: JSON.stringify({ clientMessageId: 'off-2', text: '离线期间消息二', targetRoleIds: [] }),
    })
    await req(gw.port, gw.token, `/v1/chats/chat-star-main/messages/${m1.json.messageId}`, { method: 'DELETE' })

    const delta = await req(gw.port, gw.token, `/v1/sync?sinceRev=${anchorRev}`)
    expect(delta.status).toBe(200)
    expect(delta.json.rev).toBeGreaterThan(anchorRev)
    expect(delta.json.messages.some(m => m.id === m2.json.messageId)).toBe(true)
    expect(delta.json.deletedMessageIds.some(d => d.id === m1.json.messageId)).toBe(true)
  }, 15_000)
})
