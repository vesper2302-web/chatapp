import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'

it('checks a still submitted user bubble without resending and places the missing reply before the next turn', async () => {
  const [html, js] = await Promise.all(['index.html','app.js'].map(f => readFile(new URL('./mobile-web/'+f,import.meta.url),'utf8')))
  const { window } = new JSDOM(html,{url:'http://127.0.0.1:19310/#token=mock', runScripts:'outside-only', pretendToBeVisual:true})
  const messages = [
    {id:'first',seq:31,type:'user',content:'第一轮',createdAt:1,deliveries:[{roleId:'r',state:'submitted'}]},
    {id:'next',seq:33,type:'user',content:'第二轮',createdAt:2},
  ]
  const posts = []
  window.WebSocket = class { close() {} send() {} }
  window.fetch = async (url, options) => {
    const path = new URL(url).pathname
    if (options.method === 'POST') {
      posts.push([path, JSON.parse(options.body)])
      return Response.json({message:{id:'late',type:'assistant',roleId:'r',status:'received',sourceMessageId:'first',seq:35,createdAt:3,content:'晚到的回答'}})
    }
    if (path.endsWith('/status')) return Response.json({daemonConnected:true,extensionConnected:true,browserReady:true})
    if (path.endsWith('/chats')) return Response.json({chats:[{id:'c',name:'测试'}]})
    if (path.endsWith('/messages')) return Response.json({messages,hasMore:false})
    return Response.json({id:'c',name:'测试',roles:[{id:'r',name:'奈奈',site:'gemini',state:'thinking',activeMessageId:'first'}],lastSeq:33})
  }
  try {
    window.eval(js)
    const q = selector => window.document.querySelector(selector)
    await vi.waitFor(() => expect(q('[data-msg-id="first"] .bubble')).toBeTruthy())
    q('[data-msg-id="first"] .bubble').dispatchEvent(new window.MouseEvent('contextmenu',{bubbles:true}))
    q('[data-probe="r"]').click()
    await vi.waitFor(() => expect(q('[data-msg-id="late"]')).toBeTruthy())
    expect(posts).toEqual([['/v1/chats/c/messages/first/resync',{roleId:'r'}]])
    expect([...q('#messageList').children].map(n=>n.dataset.msgId)).toEqual(['first','late','next'])
    const jump = vi.fn()
    q('[data-msg-id="late"]').scrollIntoView = jump
    q('#toast button').click()
    expect(jump).toHaveBeenCalledOnce()
  } finally { window.close() }
})

it('starts preloaded speech inside the tap and expands the compact bubble transcript', async () => {
  const [html, js] = await Promise.all(['index.html', 'app.js'].map(file => readFile(new URL('./mobile-web/' + file, import.meta.url), 'utf8')))
  const { window } = new JSDOM(html, { url: 'http://127.0.0.1:19310/#token=mobile-only', runScripts: 'outside-only', pretendToBeVisual: true })
  const { document } = window
  const roles = [{ id: 'gpt', site: 'chatgpt', name: '琪琪', state: 'ready' }, { id: 'gem', site: 'gemini', name: '奈奈', state: 'ready' }]
  const sent = []
  const resume = vi.fn(() => Promise.resolve())
  const start = vi.fn()
  let insideTap = false
  let mediaBlocked = false
  const playback = vi.fn(() => {
    if (insideTap && !mediaBlocked) return Promise.resolve()
    return Promise.reject(new window.DOMException('native decoder unavailable', 'NotSupportedError'))
  })
  window.AudioContext = class {
    state = 'suspended'
    resume() {
      if (!insideTap) return Promise.reject(new Error('gesture required'))
      return resume().then(() => new Promise(resolve => setTimeout(() => {
        this.state = 'running'
        resolve()
      }, 60)))
    }
    decodeAudioData() { return Promise.resolve({}) }
    createBufferSource() { return { start, stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() } }
  }
  window.URL.createObjectURL = () => 'blob:voice-test'
  window.URL.revokeObjectURL = vi.fn()
  window.HTMLMediaElement.prototype.play = playback
  window.HTMLMediaElement.prototype.pause = vi.fn()
  let socket
  window.WebSocket = class { constructor() { socket = this } close() {} send() {} }
  window.fetch = async (url, { method = 'GET', body }) => {
    const { pathname } = new URL(url)
    if (pathname.endsWith('/status')) return Response.json({ daemonConnected: true, extensionConnected: true, browserReady: true })
    if (pathname === '/v1/chats') return Response.json({ chats: [{ id: 'c', name: '星语' }] })
    if (pathname === '/v1/chats/c') return Response.json({ id: 'c', name: '星语', roles })
    if (pathname.endsWith('/messages') && method === 'GET') return Response.json({ messages: [], hasMore: false })
    if (pathname.endsWith('/tts')) return new Response(new Uint8Array(24000), { headers: { 'Content-Type': 'audio/mpeg' } })
    if (method === 'PUT') {
      sent.push([pathname, JSON.parse(body)])
      return Response.json({ voiceMode: 'sometimes' })
    }
    if (method === 'POST') {
      sent.push([pathname, JSON.parse(body)])
      return Response.json({ messageId: 'sent', seq: 1, deliveries: [] }, { status: 202 })
    }
    return new Response(null, { status: 404 })
  }
  try {
    window.eval(js)
    await vi.waitFor(() => expect(socket).toBeTruthy())
    const byId = id => document.getElementById(id)
    const audience = byId('audience')
    const orb = byId('orb')
    expect(audience.getAttribute('aria-expanded')).toBe('false')
    expect(audience.querySelectorAll('img')).toHaveLength(2)
    audience.click()
    expect(byId('targets').classList.contains('hidden')).toBe(false)
    byId('btnSwapOrder').click()
    expect(audience.querySelector('img').alt).toBe('奈奈')
    audience.click()
    document.querySelector('[data-target="gem"]').click()
    expect(audience.querySelectorAll('img')).toHaveLength(1)
    expect(byId('msgInput').placeholder).toBe('问 奈奈…')
    audience.click()
    byId('btnSwapOrder').click()
    expect(audience.querySelectorAll('img')).toHaveLength(2)
    byId('smile').click()
    byId('emojis').firstElementChild.click()
    expect(byId('msgInput').value).toBe('🥰')
    orb.click()
    expect(byId('chatPanel').classList.contains('hidden')).toBe(false)
    byId('btnSettings').click()
    expect(byId('chatPanel').classList.contains('hidden')).toBe(true)
    const mode = document.querySelector('[data-role-card="gpt"] .role-voice-mode')
    mode.value = 'sometimes'
    mode.dispatchEvent(new window.Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(sent[0]).toEqual(['/v1/chats/c/roles/gpt/voice', { mode: 'sometimes' }]))
    const next = document.getElementById('btnNextVoice')
    audience.click()
    next.click()
    next.click()
    expect(next.textContent).toBe('语音 · 琪琪')
    const input = document.getElementById('msgInput')
    input.value = '你好'
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    document.getElementById('btnSend').click()
    await vi.waitFor(() => expect(sent[1]?.[1].voiceRoleIds).toEqual(['gpt']))
    await vi.waitFor(() => expect(next.getAttribute('aria-pressed')).toBe('false'))
    await socket.onmessage({ data: JSON.stringify({
      chatId: 'c', type: 'message.created',
      data: { id: 'reply', seq: 2, type: 'assistant', roleId: 'gpt', status: 'received', content: '星语语音原文', voice: { state: 'ready', explicit: true } },
    }) })
    const row = () => document.querySelector('[data-msg-id="reply"]')
    const play = () => row().querySelector('.voice-play')
    expect(play().getAttribute('aria-label')).toBe('播放')
    expect(play().textContent).not.toContain('播放语音')
    expect(play().querySelectorAll('.voice-wave i')).toHaveLength(12)
    expect(row().querySelector('.voice-transcript-card')).toBeNull()
    await vi.waitFor(() => expect(play().textContent).toBe('3″'))
    insideTap = true
    play().click()
    insideTap = false
    expect(playback).toHaveBeenCalledTimes(1)
    expect(resume).toHaveBeenCalledTimes(1)
    row().querySelector('[data-voice-text]').click()
    expect(row().querySelector('[data-voice-text]').getAttribute('aria-expanded')).toBe('true')
    expect(row().querySelector('.voice-transcript-card').textContent).toContain('星语语音原文')
    mediaBlocked = true
    await socket.onmessage({ data: JSON.stringify({
      chatId: 'c', type: 'message.created',
      data: { id: 'on-demand', seq: 3, type: 'assistant', roleId: 'gpt', status: 'received', content: '另一条!', canSpeak: true },
    }) })
    insideTap = true
    document.querySelector('[data-voice-play="on-demand"]').click()
    insideTap = false
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    expect(orb.getAttribute('aria-label')).toBe('停止语音')
    orb.click()
    expect(orb.classList.contains('on-air')).toBe(false)
    await socket.onmessage({ data: JSON.stringify({
      chatId: 'c', type: 'message.updated',
      data: { id: 'reply', seq: 2, type: 'assistant', roleId: 'gpt', status: 'received', content: '（摇尾巴）' },
    }) })
    const fallback = document.querySelector('[data-msg-id="reply"]')
    expect(fallback.textContent).toContain('摇尾巴')
    expect(fallback.querySelector('[data-voice-play]')).toBeNull()
  } finally { window.close() }
})

it('renders attachments without replacing the image, sends a pasted image alone, and confirms resets', async () => {
  const [html, script] = await Promise.all(['index.html', 'app.js'].map(file => readFile(new URL(`./mobile-web/${file}`, import.meta.url), 'utf8')))
  const { window } = new JSDOM(html, { url: 'http://127.0.0.1:19310/#token=mobile-only', runScripts: 'outside-only', pretendToBeVisual: true })
  const { document } = window
  const byId = id => document.getElementById(id)
  const roles = [{ id: 'gpt', site: 'chatgpt', name: '琪琪', state: 'ready' }, { id: 'gem', site: 'gemini', name: '奈奈', state: 'ready' }]
  const calls = []
  let socket
  let urlNumber = 0
  let historyClearedAt
  let chatName = '星语'
  const attachment = { id: 'ai-image', type: 'image', status: 'ready', fileName: 'picture.png', mimeType: 'image/png' }
  const failed = { id: 'failed', seq: 2, type: 'assistant', roleId: 'gem', status: 'error', content: '⚠️ 未检测到回复', createdAt: 2 }
  const messages = [{ id: 'ai', seq: 1, type: 'assistant', roleId: 'gpt', content: '', createdAt: 1, attachments: [attachment] }, failed]
  window.WebSocket = class { constructor() { socket = this } close() {} send() {} }
  window.Image = class { naturalWidth = 16; naturalHeight = 16; async decode() {} }
  window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
  window.URL.createObjectURL = () => `blob:mock-${++urlNumber}`
  window.URL.revokeObjectURL = vi.fn()
  window.fetch = async (url, options) => {
    const { pathname } = new URL(url)
    const { method = 'GET', headers, body } = options
    calls.push({ pathname, method, headers, body: body && JSON.parse(body) })
    if (pathname === '/v1/status') return Response.json({ daemonConnected: true, extensionConnected: true, browserReady: true })
    if (pathname === '/v1/chats') return Response.json({ chats: [{ id: 'c', name: chatName }] })
    if (pathname === '/v1/chats/c' && method === 'PATCH') {
      chatName = JSON.parse(body).name
      return Response.json({ id: 'c', name: chatName })
    }
    if (pathname === '/v1/chats/c') return Response.json({ id: 'c', name: chatName, roles, historyClearedAt, lastSeq: messages.at(-1)?.seq ?? 0, eventCursor: 1 })
    if (pathname.endsWith('/roles/gem/retry')) return Response.json({ messageId: 'prompt' }, { status: 202 })
    if (pathname.endsWith('/messages/failed/resync')) {
      const first = calls.filter(call => call.pathname === pathname).length === 1
      return Response.json({ message: { ...failed, id: first ? 'other' : failed.id, status: 'received', content: '补回来了' } })
    }
    if (pathname.endsWith('/attachments/ai-image')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } })
    if (pathname.endsWith('/roles/gpt/new-chat')) return Response.json({ ...roles[0], state: 'loading' })
    if (pathname.endsWith('/clear')) { messages.length = 0; historyClearedAt = (historyClearedAt ?? 0) + 1; return Response.json({ ok: true }) }
    if (pathname.endsWith('/messages') && method === 'GET') return Response.json({ messages, hasMore: false })
    if (pathname.endsWith('/messages')) return Response.json({ messageId: 'sent', seq: 2, deliveries: [] }, { status: 202 })
    return new Response(null, { status: 404 })
  }

  try {
    window.eval(script)
    const emit = (type, data) => socket.onmessage({ data: JSON.stringify({ chatId: 'c', type, data }) })
    const image = () => document.querySelector('[data-attachment-id="ai-image"] img')
    await vi.waitFor(() => expect(image()?.getAttribute('src')).toMatch(/^blob:mock-/))
    const row = id => document.querySelector(`[data-msg-id="${id}"]`)
    const action = (id, label) => [...row(id).querySelectorAll('button')].find(btn => btn.textContent.trim() === label)
    expect(action('ai', '复制')).toBeUndefined()
    const openMenu = id => {
      row(id).querySelector('.bubble').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true }))
      expect(byId('bubbleMenu').classList.contains('hidden')).toBe(false)
    }
    openMenu('ai')
    expect(byId('btnBubbleCopy').classList.contains('hidden')).toBe(true)
    expect(byId('btnBubbleQuote').classList.contains('hidden')).toBe(false)
    expect(row('failed').querySelector('.reply-gap svg')).toBeTruthy()
    row('failed').querySelector('.bubble').click()
    expect(byId('replyBar').classList.contains('hidden')).toBe(true)
    openMenu('failed')
    byId('btnBubbleQuote').click()
    expect(byId('replyBarText').textContent).toBe('⚠️ 未检测到回复')
    byId('btnCancelReply').click()
    document.execCommand = vi.fn(() => true)
    openMenu('failed')
    byId('btnBubbleCopy').click()
    await vi.waitFor(() => expect(byId('toast').textContent).toBe('已复制'))
    expect(document.execCommand).toHaveBeenCalledWith('copy')
    action('failed', '重新发送').click()
    await vi.waitFor(() => expect(calls.find(call => call.pathname.endsWith('/roles/gem/retry'))?.body).toEqual({ messageId: 'failed' }))
    await vi.waitFor(() => expect(action('failed', '重新拉取回复')?.disabled).toBe(false))
    action('failed', '重新拉取回复').click()
    await vi.waitFor(() => expect(calls.find(call => call.pathname.endsWith('/messages/failed/resync'))?.body).toEqual({ roleId: 'gem' }))
    await vi.waitFor(() => expect(byId('toast').textContent).toContain('没能核对原回复'))
    expect(row('failed').querySelector('.reply-gap')).toBeTruthy()
    action('failed', '重新拉取回复').click()
    await vi.waitFor(() => expect(row('failed').textContent).toContain('补回来了'))
    await emit('message.updated', { ...failed, status: 'received', content: '补回来了' })
    expect(row('failed').textContent).toContain('补回来了')
    expect(action('failed', '重新发送')).toBeUndefined()
    const recovered = row('failed')
    await emit('role.updated', { ...roles[0], state: 'thinking' })
    expect(byId('speaker').querySelector('img').alt).toBe('琪琪')
    const waitForTyping = name => vi.waitFor(() => expect(byId('typingIndicator').textContent).toContain(name + ' 正在输入'), { timeout: 2000 })
    await waitForTyping('琪琪')
    expect(byId('typingIndicator').querySelector('img').getAttribute('src')).toBe('/avatar-gpt.png')
    await emit('role.updated', roles[0])
    await emit('role.updated', { ...roles[1], state: 'busy' })
    await waitForTyping('奈奈')
    await emit('role.updated', roles[1])
    expect(byId('typingIndicator').classList.contains('hidden')).toBe(true)
    expect(row('failed')).toBe(recovered)
    await emit('message.created', { id: 'waiting', seq: 3, type: 'user', content: '你好', deliveries: [{ roleId: 'gem', state: 'submitted' }] })
    await waitForTyping('奈奈')
    await emit('role.updated', { ...roles[1], state: 'thinking', activeMessageId: 'waiting' })
    await emit('message.created', { id: 'lateError', seq: 4, type: 'assistant', roleId: 'gem', sourceMessageId: 'waiting', status: 'error', content: '回复失败' })
    expect(byId('typingIndicator').classList.contains('hidden')).toBe(true)
    expect(byId('speaker').classList.contains('hidden')).toBe(true)
    await emit('message.deleted', { id: 'lateError' })
    await emit('message.created', { id: 'answer', seq: 4, type: 'assistant', roleId: 'gem', sourceMessageId: 'waiting', status: 'received', content: '奈奈：琪琪，你好呀' })
    expect(row('answer').querySelector('.bubble-body').textContent).toBe('琪琪，你好呀')
    await emit('message.created', { id: 'onlyGpt', seq: 5, type: 'user', content: '单独问琪琪', deliveries: [{ roleId: 'gpt', state: 'replied' }] })
    await emit('role.updated', { ...roles[1], state: 'thinking', activeMessageId: 'earlier' })
    await new Promise(resolve => setTimeout(resolve, 780))
    expect(byId('typingIndicator').classList.contains('hidden')).toBe(true)
    expect(byId('speaker').classList.contains('hidden')).toBe(true)
    expect(row('failed')).toBe(recovered)
    expect(calls.find(call => call.pathname.endsWith('/ai-image')).headers.Authorization).toBe('Bearer mobile-only')
    const rendered = image()
    await socket.onmessage({ data: JSON.stringify({ chatId: 'c', type: 'message.updated', data: { ...messages[0], content: '画好了' } }) })
    expect(image()).toBe(rendered)
    image().click()
    await vi.waitFor(() => expect(byId('imageLightbox').open).toBe(true))
    expect(byId('lightboxSave').download).toBe('picture.png')
    expect(calls.filter(call => call.pathname.endsWith('/ai-image'))).toHaveLength(1)
    byId('imageLightbox').close()

    const paste = new window.Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { files: [new window.File([new Uint8Array([1, 2, 3])], 'paste.png', { type: 'image/png' })] } })
    byId('msgInput').dispatchEvent(paste)
    await vi.waitFor(() => expect(byId('btnSend').disabled).toBe(false))
    expect(document.querySelector('#draftImages img')).toBeTruthy()
    byId('btnSend').click()
    await vi.waitFor(() => expect(calls.find(call => call.pathname.endsWith('/messages') && call.method === 'POST')?.body).toMatchObject({
      text: '', targetRoleIds: ['gpt', 'gem'], images: [{ name: 'paste.png', mimeType: 'image/png', dataBase64: 'AQID' }],
    }))
    expect(byId('draftImages').classList.contains('hidden')).toBe(true)

    byId('btnSettings').click()
    byId('chatNameInput').value = ' 龙猫和她们的人类 '
    byId('chatNameForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(byId('chatTitle').textContent).toBe('龙猫和她们的人类'))
    expect(byId('chatList').textContent).toContain('龙猫和她们的人类')
    document.querySelector('[data-role-card="gpt"] .role-new-chat-btn').click()
    expect(byId('newChatDialog').open).toBe(true)
    expect(calls.some(call => call.pathname.endsWith('/new-chat'))).toBe(false)
    byId('btnConfirmRoleNewChat').click()
    await vi.waitFor(() => expect(calls.some(call => call.pathname.endsWith('/roles/gpt/new-chat'))).toBe(true))

    for (const [button, resetPages] of [['btnClearHistory', false], ['btnResetPages', true]]) {
      const count = calls.filter(call => call.pathname.endsWith('/clear')).length
      await vi.waitFor(() => expect(byId('btnNewChat').disabled).toBe(false))
      byId('btnNewChat').click()
      expect(byId('newChatDialog').open).toBe(true)
      byId(button).click()
      await vi.waitFor(() => expect(calls.filter(call => call.pathname.endsWith('/clear'))[count]?.body).toEqual({ resetPages }))
    }
  } finally {
    window.close()
  }
})
