import { afterEach, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'
import { createControlDaemon, MAX_CONTROL_BYTES } from './openteam-daemon.mjs'

const cleanup = []
afterEach(async () => {
  for (const close of cleanup.reverse()) await close()
  cleanup.length = 0
})

it('proxies authenticated messages, correlates replies and replays mobile events', async () => {
  const chat = { id: 'c', name: 'Chat', roleIds: ['r'], messageIds: [], nextMessageSeq: 1 }
  const role = { id: 'r', name: 'Role', chatSite: 'gemini', status: 'ready', siteHealth: { siteId: 'gemini', status: 'ready' } }
  const store = { chatOrder: ['c'], currentChatId: 'c', settings: {}, chatsById: { c: chat }, rolesById: { r: role }, messagesById: {} }
  const releases = []
  const daemon = createServer(async (req, res) => {
    const send = value => res.end(JSON.stringify(value))
    if (req.url === '/status') return send({ ok: true, extensionConnected: true })
    if (req.headers.authorization !== 'Bearer local-only') return send({ ok: false, error: { code: 'permission_denied' } })
    const parts = []
    for await (const part of req) parts.push(part)
    const { action, payload } = JSON.parse(Buffer.concat(parts).toString())
    if (action === 'store.get') return send({ ok: true, data: { store, bindings: [{ chatId: 'c', roleId: 'r', tabId: 10, frameId: 0, ready: true }] } })
    if (action === 'role.update') {
      Object.assign(role, payload)
      return send({ ok: true, data: { role } })
    }
    if (action === 'role.newChat') return send({ ok: true, data: { role } })
    if (action === 'chat.update' && payload.chatId === 'c') {
      chat.name = payload.name
      return send({ ok: true, data: { id: chat.id, name: chat.name } })
    }
    if (action === 'message.resync' && payload.chatId === 'c' && payload.roleId === 'r' && payload.messageId === 'reply') {
      const message = store.messagesById.reply
      message.content = 'recovered answer'
      message.status = 'received'
      store.messagesById.m.deliveryStatus.r = 'received'
      return send({ ok: true, data: { message } })
    }
    if (action === 'role.retry' && payload.chatId === 'c' && payload.roleId === 'r' && payload.messageId === 'reply') {
      return send({ ok: true, data: { messageId: 'm' } })
    }
    if (action === 'task.advance') {
      releases.push(payload)
      store.messagesById.m.clientReleaseCount = payload.count
      return send({ ok: true, data: {} })
    }
    if (action === 'chat.activate') return send({ ok: true, data: {} })
    const existing = store.messagesById.m
    if (existing && existing.content !== payload.content) return send({ ok: false, error: { code: 'idempotency_conflict' } })
    const message = existing ?? { id: 'm', seq: chat.nextMessageSeq++, type: 'user', targetRoleIds: payload.targetRoleIds, content: payload.content, createdAt: 1, deliveryStatus: { r: 'pending', s: 'pending' }, clientReleaseCount: payload.publishBeforeRelay ? 1 : undefined }
    if (!existing) chat.messageIds.push(message.id)
    store.messagesById.m = message
    send({ ok: true, data: { message } })
  })
  await new Promise(done => daemon.listen(0, '127.0.0.1', done))
  cleanup.push(() => new Promise(done => { daemon.close(done); daemon.closeIdleConnections() }))
  const staticRoot = await mkdtemp(join(tmpdir(), 'openteam-gateway-'))
  cleanup.push(() => rm(staticRoot, { recursive: true, force: true }))
  await writeFile(join(staticRoot, 'index.html'), 'mobile')
  const streamedWave = Buffer.from('52494646ffffffff57415645666d74201000000001000100c05d000080bb00000200100064617461ffffffff01000200', 'hex')
  const fetchAudio = vi.fn(async () => new Response(streamedWave, { headers: { 'Content-Type': 'audio/wav' } }))
  const gateway = await createMobileGateway({
    port: 0, host: '127.0.0.1', token: 'mobile-only', daemonToken: 'local-only',
    daemonPort: daemon.address().port, staticRoot, pollMs: 20, voice: { fetchAudio },
  })
  cleanup.push(gateway.close)
  const base = `http://127.0.0.1:${gateway.port}`
  const headers = { Authorization: 'Bearer mobile-only', 'Content-Type': 'application/json' }
  const chatPath = '/v1/chats/c'
  const get = async path => (await fetch(base + path, { headers })).json()
  const send = (path, method, body) => fetch(base + path, { headers, method, body: JSON.stringify(body) })
  expect(await (await fetch(base + '/fallback')).text()).toBe('mobile')
  expect(await (await fetch(base + '/v1/health')).json()).toEqual({ ok: true })
  expect((await fetch(base + '/v1/chats')).status).toBe(401)
  expect(await get('/v1/status')).toEqual({ daemonConnected: true, extensionConnected: true, browserReady: true })
  expect(await get('/v1/chats')).toMatchObject({ chats: [{ id: 'c', name: 'Chat' }] })
  const { eventCursor, roles } = await get(chatPath)
  expect(roles[0].siteHealth).toEqual(role.siteHealth)
  expect((await send(chatPath + '/activate', 'POST')).status).toBe(202)
  const body = { clientMessageId: 'client', text: 'hello', targetRoleIds: ['r', 's'] }
  const accepted = await send(chatPath + '/messages', 'POST', { ...body, voiceRoleIds: ['r'] })
  expect(accepted.status).toBe(202)
  expect(await accepted.json()).toEqual({ messageId: 'm', seq: 1, deliveries: [{ roleId: 'r', state: 'queued' }, { roleId: 's', state: 'queued' }] })
  expect((await (await send(chatPath + '/messages', 'POST', body)).json()).messageId).toBe('m')
  const conflict = await send(chatPath + '/messages', 'POST', { ...body, text: 'different' })
  expect(conflict.status).toBe(409)
  expect((await conflict.json()).error).toMatchObject({ code: 'idempotency_conflict', retryable: false })
  const socket = new WebSocket(base.replace('http:', 'ws:') + '/v1/events')
  cleanup.push(() => socket.close())
  const events = []
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data)
    events.push(event)
    if (event.type === 'auth.ok') socket.send(JSON.stringify({ type: 'subscribe', chatId: 'c', afterEventId: eventCursor }))
  })
  socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'auth', token: 'mobile-only' })))
  await vi.waitFor(() => expect(events.some(event => event.type === 'message.created' && event.data.id === 'm')).toBe(true))
  expect((await send(chatPath, 'PATCH', { name: ' ' })).status).toBe(400)
  expect(await (await send(chatPath, 'PATCH', { name: ' 龙猫和她们的人类 ' })).json())
    .toEqual({ id: 'c', name: '龙猫和她们的人类' })
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
    type: 'chat.updated', data: { id: 'c', name: '龙猫和她们的人类' },
  })))
  expect(await get('/v1/chats')).toMatchObject({ chats: [{ id: 'c', name: '龙猫和她们的人类' }] })
  for (const [id, sourceMessageId] of [['wrong', 'other'], ['reply', 'm']]) {
    store.messagesById[id] = { id, sourceMessageId, type: 'assistant', roleId: 'r', seq: chat.nextMessageSeq++, content: 'answer', createdAt: 2, status: id === 'reply' ? 'error' : 'received' }
    chat.messageIds.push(id)
  }
  store.messagesById.m.deliveryStatus.r = 'error'
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
    type: 'message.created', data: expect.objectContaining({ id: 'reply', status: 'error' }),
  })))
  const retry = await send(chatPath + '/roles/r/retry', 'POST', { messageId: 'reply' })
  expect(retry.status).toBe(202)
  expect(await retry.json()).toEqual({ messageId: 'm' })
  expect((await send(chatPath + '/roles/r/retry', 'POST', { messageId: '' })).status).toBe(400)
  expect((await send(chatPath + '/messages/reply/resync', 'POST', { roleId: '' })).status).toBe(400)
  const resync = await send(chatPath + '/messages/reply/resync', 'POST', { roleId: 'r' })
  expect(resync.status).toBe(200)
  expect(await resync.json()).toMatchObject({ message: { id: 'reply', content: 'recovered answer', status: 'received' } })
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
    type: 'message.updated', data: expect.objectContaining({ id: 'reply', content: 'recovered answer', status: 'received' }),
  })))
  store.messagesById.wrong.status = 'error'
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
    type: 'message.updated', data: expect.objectContaining({ id: 'reply', voice: { state: 'ready', explicit: true } }),
  })))
  expect(fetchAudio).toHaveBeenCalledTimes(1)
  const voicePath = chatPath + '/messages/reply/tts'
  expect((await fetch(base + voicePath, { method: 'POST' })).status).toBe(401)
  const audio = await send(voicePath, 'POST')
  expect(audio.headers.get('content-type')).toBe('audio/wav')
  const bytes = Buffer.from(await audio.arrayBuffer())
  expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8)
  expect(bytes.readUInt32LE(40)).toBe(bytes.length - 44)
  expect(bytes.subarray(44)).toEqual(streamedWave.subarray(44))
  expect(fetchAudio).toHaveBeenCalledTimes(1)
  expect(await (await send(chatPath + '/roles/r/voice', 'PUT', { mode: 'sometimes' })).json()).toEqual({ voiceMode: 'sometimes' })
  expect((await get(chatPath)).roles[0].voiceMode).toBe('sometimes')
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
    type: 'message.updated', data: expect.objectContaining({ id: 'wrong', content: 'answer', status: 'error' }),
  })))
  const delivery = await get(chatPath + '/messages/m/delivery')
  expect(delivery.deliveries).toEqual([{ roleId: 'r', state: 'replied', replyMessageId: 'reply' }, { roleId: 's', state: 'queued' }])
  await vi.waitFor(() => expect(releases).toEqual([{ chatId: 'c', messageId: 'm', count: 2 }]))
  expect(await get(chatPath + '/messages?limit=1')).toMatchObject({
    messages: [{ id: 'm', deliveries: delivery.deliveries }], nextAfterSeq: 1, hasMore: true,
  })
  const patch = await send(chatPath + '/roles/r', 'PATCH', { promptMode: 'relay', siteBinding: { url: 'https://gemini.google.com/gem/example', mode: 'entry' } })
  expect(await patch.json()).toMatchObject({ promptMode: 'relay', siteBinding: { mode: 'entry' }, voiceMode: 'sometimes' })
  expect(await (await send(chatPath + '/roles/r/new-chat', 'POST')).json()).toMatchObject({ voiceMode: 'sometimes' })
  await vi.waitFor(() => expect(events.map(event => event.type)).toContain('role.updated'))
  expect(events.findIndex(event => event.type === 'message.created' && event.data.id === 'reply'))
    .toBeLessThan(events.findIndex(event => event.type === 'delivery.updated' && event.data.deliveries[0].state === 'replied'))
}, 15_000)

it('transfers pure images and authenticated large AI replies through the real daemon WebSocket', async () => {
  const daemon = await createControlDaemon({ port: 0, token: 'local-only', logToConsole: false })
  cleanup.push(daemon.close)
  const gateway = await createMobileGateway({ port: 0, host: '127.0.0.1', token: 'mobile-only', daemonToken: 'local-only', daemonPort: daemon.port })
  cleanup.push(gateway.close)
  const extension = new WebSocket(`ws://127.0.0.1:${daemon.port}/ext`)
  cleanup.push(() => extension.close())
  const chat = { id: 'c', name: 'Chat', roleIds: ['r'], messageIds: ['ai'], nextMessageSeq: 2 }
  const role = { id: 'r', name: '琪琪', chatSite: 'chatgpt', status: 'ready' }
  const assistant = { id: 'ai', seq: 1, type: 'assistant', content: '', status: 'received', attachments: [{ id: 'ai-image', type: 'image', status: 'ready', alt: '产品图', width: 1600, mimeType: 'image/png', fileName: 'ai.png' }] }
  const store = { chatOrder: ['c'], currentChatId: 'c', settings: {}, chatsById: { c: chat }, rolesById: { r: role }, messagesById: { ai: assistant } }
  const generated = Buffer.alloc(9 * 1024 * 1024, 0x4d)
  const uploaded = Buffer.alloc(1_300_000, 0x79)
  const uploads = []
  const clears = []
  const chunks = []
  extension.addEventListener('open', () => extension.send(JSON.stringify({ type: 'hello', profileId: 'test', extensionVersion: 'test', protocolVersion: 1 })))
  extension.addEventListener('message', ({ data: raw }) => {
    const { command: { id, action, payload } } = JSON.parse(raw)
    let data
    let error
    if (action === 'store.get') data = { store, bindings: [] }
    if (action === 'task.post') {
      uploads.push(payload)
      const attachments = [{ id: 'user-image', type: 'image', status: 'ready', mimeType: 'image/png', fileName: payload.images[0].name }]
      const message = { id: 'user', seq: chat.nextMessageSeq++, type: 'user', content: payload.content, targetRoleIds: payload.targetRoleIds, attachments }
      chat.messageIds.push(message.id)
      store.messagesById[message.id] = message
      data = { message }
    }
    if (action === 'attachment.get') {
      const bytes = payload.attachmentId === 'user-image' ? uploaded : generated
      const fileName = payload.attachmentId === 'user-image' ? 'user.png' : 'ai.png'
      chunks.push(payload)
      if (payload.chatId !== 'c') error = { code: 'attachment_not_found' }
      else data = { id: payload.attachmentId, fileName, mimeType: 'image/png', size: bytes.length,
        dataBase64: bytes.subarray(payload.offset, payload.offset + payload.length).toString('base64') }
    }
    if (action === 'chat.clear') { clears.push(payload); data = {} }
    if (action === 'role.newChat') data = { role: { ...role, status: 'loading' } }
    extension.send(JSON.stringify({ type: 'result', result: { id, ok: !error, data, error } }))
  })
  await vi.waitFor(() => expect(daemon.status().extensionVersion).toBe('test'))

  const url = `http://127.0.0.1:${gateway.port}/v1/chats/c`
  const headers = { Authorization: 'Bearer mobile-only', 'Content-Type': 'application/json' }
  const post = (path, input) => fetch(url + path, { headers, method: 'POST', body: input === undefined ? undefined : JSON.stringify(input) })
  const body = { clientMessageId: 'image-turn', text: '', targetRoleIds: ['r'], images: [{ name: 'user.png', mimeType: 'image/png', dataBase64: uploaded.toString('base64') }] }
  expect((await post('/clear')).status).toBe(200)
  expect((await post('/clear', { resetPages: true })).status).toBe(200)
  expect(clears).toEqual([{ chatId: 'c', resetPages: false }, { chatId: 'c', resetPages: true }])
  expect(await (await post('/roles/r/new-chat')).json()).toMatchObject({ id: 'r', state: 'loading' })
  const sent = await post('/messages', body)
  expect(sent.status).toBe(202)
  expect(await sent.json()).toMatchObject({ messageId: 'user', attachments: [{ id: 'user-image', fileName: 'user.png' }] })
  expect(uploads[0]).toMatchObject({ content: '', images: body.images })
  expect((await post('/messages', { ...body, images: [{ ...body.images[0], mimeType: 'image/svg+xml' }] })).status).toBe(400)
  expect((await post('/messages', { ...body, images: [{ ...body.images[0], dataBase64: 'A'.repeat(14_000_000) }] })).status).toBe(413)
  const tooLarge = await fetch(url + '/messages', { method: 'POST', headers, body: Buffer.alloc(MAX_CONTROL_BYTES + 1) })
  expect(tooLarge.status).toBe(413)

  const history = await (await fetch(url + '/messages', { headers })).json()
  expect(history.messages.map(message => message.attachments[0])).toEqual([assistant.attachments[0], expect.objectContaining({ id: 'user-image' })])
  expect((await fetch(url + '/attachments/ai-image')).status).toBe(401)
  expect((await fetch(url.replace(/\/c$/, '/other') + '/attachments/ai-image', { headers })).status).toBe(404)
  for (const [id, original] of [['user-image', uploaded], ['ai-image', generated]]) {
    const response = await fetch(url + `/attachments/${id}`, { headers })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('cache-control')).toBe('private, max-age=3600')
    expect(Buffer.from(await response.arrayBuffer()).equals(original)).toBe(true)
  }
  expect(chunks.filter(item => item.chatId === 'c' && item.attachmentId === 'ai-image').map(item => item.offset)).toEqual([0, 8 * 1024 * 1024])
}, 20_000)
