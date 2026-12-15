// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://gemini.google.com/app/test-conversation"}

import { afterEach, expect, it, vi } from 'vitest'
import { createMessageRouter } from '../background/messageRouter'
import { createPromptSender } from '../background/promptDelivery'
import { createRuntimeFrameRegistry } from '../background/runtimeFrames'
import { createDefaultStore } from '../group/store'
import type { BackgroundToRoleMessage, RoleToBackgroundMessage } from '../group/runtimeProtocol'
import type { OpenTeamStore } from '../group/types'

afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock('../background/storeAccess')
  vi.unstubAllGlobals()
  delete (window as unknown as Record<string, unknown>).__OPENTEAM_LOADED__
})

it.each([
  ['short', 'OK', true],
  ['normal', 'The requested Gemini response contains enough text for the regular settle window.', false],
] as const)('submits and stores a %s Gemini reply from a top-level tab', async (_, answer, rejectFirstReport) => {
  vi.useFakeTimers()
  vi.resetModules()
  const chatId = 'chat-gemini'
  const roleId = 'gemini'
  const tabId = 544329981
  const documentId = 'gemini-document'
  const store = createDefaultStore()
  store.chatsById[chatId] = {
    id: chatId, name: 'Test', mode: 'independent', roleIds: [roleId],
    messageIds: [], nextMessageSeq: 3, status: 'ready', createdAt: 0, updatedAt: 0,
  }
  store.rolesById[roleId] = {
    id: roleId, chatId, name: 'Gemini', systemPrompt: '', chatSite: 'gemini', status: 'loading',
    contextCursor: 0, createdAt: 0, updatedAt: 0,
  }
  vi.doMock('../background/storeAccess', async importOriginal => ({
    ...await importOriginal<typeof import('../background/storeAccess')>(),
    mutateStore: async (mutate: (draft: OpenTeamStore) => unknown) => ({ store, result: await mutate(store) }),
  }))
  const { createMessageHandlers } = await import('../background/messageHandlers')
  const runtimeFrames = createRuntimeFrameRegistry()
  runtimeFrames.bind({ chatId, roleId, tabId, frameId: 0, ready: false, lastSeenAt: 0 })
  let listener: (message: BackgroundToRoleMessage, sender: object, respond: (response: unknown) => void) => boolean
  let counter = 0
  const deliver = (message: BackgroundToRoleMessage) => new Promise<unknown>(resolve => listener(message, {}, resolve))
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() }
  const sendTabMessage = vi.fn(async (_tabId: number, message: BackgroundToRoleMessage) => deliver(message))
  const sendPrompt = createPromptSender({ log })
  const route = createMessageRouter(createMessageHandlers({
    runtimeFrames, sendPrompt, sendRoleMessage: async (_tab, _frame, msg) => deliver(msg as BackgroundToRoleMessage), broadcastStoreUpdated: vi.fn(), sendError: vi.fn(),
    getChatStatusFromRoles: () => 'ready', now: Date.now, newId: prefix => `${prefix}-${++counter}`,
    log,
  }))
  let rejectReport = rejectFirstReport
  const sender = { tab: { id: tabId } as chrome.tabs.Tab, frameId: 0, documentId, url: location.href }
  const outbound = vi.fn((message: RoleToBackgroundMessage, callback: (response: unknown) => void) => {
    if (message.type === 'TEAM_REPLY_RECEIVED' && rejectReport) {
      rejectReport = false
      callback({ ok: false, error: 'temporary background failure' })
      return
    }
    Promise.resolve().then(() => route(message, sender)).then(callback, error => callback({ ok: false, error: String(error) }))
  })
  vi.stubGlobal('chrome', { tabs: { sendMessage: sendTabMessage }, runtime: {
    sendMessage: outbound,
    onMessage: { addListener: (registered: typeof listener) => { listener = registered } },
  } })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(callback, 0))
  document.body.innerHTML = `
    <rich-textarea><div contenteditable="true"></div></rich-textarea>
    <button class="send-button" aria-label="Send">Send</button>
    <div hidden><button aria-label="Stop generating">Stop</button></div>
    <button aria-label="Stop reading">Stop</button>
    <user-query><message-content>User input</message-content></user-query>
    <model-response><message-content>Previous reply</message-content></model-response>
  `
  for (const button of document.querySelectorAll('button')) {
    vi.spyOn(button, 'getClientRects').mockReturnValue([{ width: 1, height: 1 }] as unknown as DOMRectList)
  }
  document.querySelector('.send-button')!.addEventListener('click', () => {
    const stop = document.createElement('button')
    stop.setAttribute('aria-label', 'Stop generating')
    vi.spyOn(stop, 'getClientRects').mockReturnValue([{ width: 1, height: 1 }] as unknown as DOMRectList)
    document.body.append(stop)
    window.setTimeout(() => document.body.insertAdjacentHTML('beforeend', `
      <model-thoughts><message-content>Intermediate thinking</message-content></model-thoughts>
      ${rejectFirstReport
        ? `<article data-message-author-role="assistant"><p>${answer}</p></article>`
        : `<div id="model-response-message-contentr_test"><p>${answer}</p></div>`}
    `), 100)
    window.setTimeout(() => stop.remove(), 2_000)
  })

  const pushState = history.pushState
  const replaceState = history.replaceState
  try {
    await import('./index')
    expect(window.top).toBe(window)
    await deliver({ type: 'TEAM_ASSIGN_ROLE', chatId, roleId, hostTabId: tabId })
    await vi.advanceTimersByTimeAsync(0)
    expect(runtimeFrames.getByRole(chatId, roleId)).toMatchObject({ ready: true, documentId })
    const queued = await route({
      type: 'GROUP_MESSAGE_SEND', chatId, targetRoleIds: [roleId],
      clientMessageId: 'mobile-id', mode: 'parallel', raw: 'Test prompt',
    }, {}) as { message: { id: string; seq: number } }
    expect(queued.message.seq).toBe(3)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sendTabMessage).toHaveBeenCalledTimes(1)
    expect(sendTabMessage).toHaveBeenCalledWith(tabId, expect.objectContaining({
      type: 'TEAM_SEND_PROMPT', messageId: queued.message.id,
    }), { frameId: 0, documentId })
    expect(store.messagesById[queued.message.id].deliveryStatus).toEqual({ [roleId]: 'sent' })
    expect(store.rolesById[roleId]).toMatchObject({ status: 'thinking', contextCursor: 3 })
    const start = store.rolesById[roleId].updatedAt
    await vi.advanceTimersByTimeAsync(50)
    await route({ type: 'TEAM_SITE_STATUS_UPDATE', chatId, roleId, siteId: 'gemini', status: 'ready' }, sender)
    expect(store.rolesById[roleId].updatedAt).toBe(start)
    expect(store.rolesById[roleId].siteHealth?.updatedAt).toBeGreaterThan(start)
    expect(outbound.mock.calls.some(([message]) => message.type === 'TEAM_REPLY_RECEIVED')).toBe(false)
    await vi.advanceTimersByTimeAsync(14_000)
    const reports = outbound.mock.calls.map(([message]) => message).filter(message => message.type === 'TEAM_REPLY_RECEIVED')
    expect(reports).toHaveLength(rejectFirstReport ? 2 : 1)
    expect(reports[0]).toMatchObject({ chatId, roleId, messageId: queued.message.id, replyAttemptId: expect.any(String), content: answer })
    expect(Object.values(store.messagesById).filter(message => message.type === 'assistant')).toMatchObject([
      { content: answer, roleId, sourceMessageId: queued.message.id, status: 'received' },
    ])
    expect(store.messagesById[queued.message.id].deliveryStatus).toEqual({ [roleId]: 'received' })
    expect(store.rolesById[roleId].status).toBe('ready')
    // After the observer is lost, relink the original turn without sending a new prompt.
    const user = store.messagesById[queued.message.id]
    const old = Object.values(store.messagesById).find(m => m.type === 'assistant')!
    Object.assign(old, { content: '回复失败', status: 'error' })
    Object.assign(store.rolesById[roleId], { promptMode: 'relay', geminiConversationId: 'test-conversation' })
    user.deliveryStatus![roleId] = 'delivery_unknown'
    document.body.innerHTML = `<div id="user-query-content-0">我：Test prompt</div>
      <div id="model-response-message-contentr_old">原轮回复</div>
      <div id="user-query-content-1">我：完全不同的另一个问题</div>
      <div id="model-response-message-contentr_new">后来的回答</div>`
    const result = await route({ type: 'GROUP_MESSAGE_RESYNC_REPLY', chatId, roleId, messageId: old.id }, {})
    expect(result).toMatchObject({ ok: true })
    expect(old).toMatchObject({ status: 'received', content: '原轮回复', sourceMessageId: user.id })
    expect(user.deliveryStatus![roleId]).toBe('received')
    expect(sendTabMessage).toHaveBeenCalledTimes(1)
  } finally {
    history.pushState = pushState
    history.replaceState = replaceState
  }
})
