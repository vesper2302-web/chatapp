// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://chatgpt.com/"}

import { afterEach, expect, it, vi } from 'vitest'
import { createMessageRouter } from '../background/messageRouter'
import { createPromptSender } from '../background/promptDelivery'
import { createRuntimeFrameRegistry } from '../background/runtimeFrames'
import type { BackgroundToRoleMessage, RoleToBackgroundMessage } from '../group/runtimeProtocol'
import { createDefaultStore } from '../group/store'
import type { OpenTeamStore } from '../group/types'

afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock('../background/storeAccess')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (window as unknown as Record<string, unknown>).__OPENTEAM_LOADED__
})

it.each(['normal', 'thinking', 'unrecognized'] as const)(
  'handles a %s ChatGPT reply across the first-prompt route in a background tab',
  async layout => {
    vi.useFakeTimers()
    vi.resetModules()
    const chatId = 'relay-chat'
    const chatgptTabId = 41
    const geminiTabId = 42
    const conversationId = '9f1b5d24-0ca2-49fa-a455-f6d21425deb0'
    const conversationUrl = 'https://chatgpt.com/c/' + conversationId
    const raw = '最后一次立正！！'
    const renderedAnswer = '已立正。'
    const answer = '**已立正。**'
    const store = createDefaultStore()
    store.chatsById[chatId] = {
      id: chatId, name: '接力', mode: 'independent', roleIds: ['chatgpt', 'gemini'],
      messageIds: [], nextMessageSeq: 1, status: 'ready', createdAt: 0, updatedAt: 0,
    }
    for (const [site, name] of [['chatgpt', 'ChatGPT'], ['gemini', 'Gemini']] as const) {
      store.rolesById[site] = {
        id: site, chatId, name, chatSite: site, promptMode: 'relay', systemPrompt: '',
        status: 'ready', contextCursor: 0, createdAt: 0, updatedAt: 0,
      }
    }
    vi.doMock('../background/storeAccess', async importOriginal => ({
      ...await importOriginal<typeof import('../background/storeAccess')>(),
      mutateStore: async (mutate: (draft: OpenTeamStore) => unknown) => ({ store, result: await mutate(store) }),
    }))
    const { createMessageHandlers } = await import('../background/messageHandlers')
    const runtimeFrames = createRuntimeFrameRegistry()
    runtimeFrames.bind({ chatId, roleId: 'chatgpt', tabId: chatgptTabId, frameId: 0, ready: false, lastSeenAt: 0 })
    runtimeFrames.bind({ chatId, roleId: 'gemini', tabId: geminiTabId, frameId: 0, ready: true, lastSeenAt: 0, documentId: 'gemini-doc' })

    let listener: (message: BackgroundToRoleMessage, sender: object, respond: (response: unknown) => void) => boolean
    const deliver = (message: BackgroundToRoleMessage) => new Promise<unknown>(resolve => listener(message, {}, resolve))
    const sendTabMessage = vi.fn(async (tabId: number, message: BackgroundToRoleMessage, _options: chrome.tabs.MessageSendOptions) =>
      tabId === chatgptTabId ? deliver(message) : { ok: true },
    )
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() }
    let counter = 0
    const route = createMessageRouter(createMessageHandlers({
      runtimeFrames, sendPrompt: createPromptSender({ log }), sendRoleMessage: vi.fn(),
      broadcastStoreUpdated: vi.fn(), sendError: vi.fn(), getChatStatusFromRoles: () => 'ready',
      now: Date.now, newId: prefix => prefix + '-' + ++counter, log,
    }))
    const sender = () => ({
      tab: { id: chatgptTabId } as chrome.tabs.Tab, frameId: 0, documentId: 'chatgpt-doc', url: location.href,
    })
    const outbound = vi.fn((message: RoleToBackgroundMessage, callback: (response: unknown) => void) => {
      Promise.resolve().then(() => route(message, sender())).then(callback, error => callback({ ok: false, error: String(error) }))
    })
    vi.stubGlobal('chrome', { tabs: { sendMessage: sendTabMessage }, runtime: {
      sendMessage: outbound,
      onMessage: { addListener: (registered: typeof listener) => { listener = registered } },
    } })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(callback, 0))
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const clipboardRead = vi.fn(() => new Promise<string>(() => {}))
    // Preserve jsdom's Navigator receiver for native getters used by the assertion library.
    vi.stubGlobal('navigator', new Proxy(navigator, {
      get: (target, key) => key === 'clipboard' ? { readText: clipboardRead } : Reflect.get(target, key, target),
    }))

    const composer = '<textarea id="prompt-textarea"></textarea><button data-testid="send-button">Send</button>'
    document.body.innerHTML = composer
    const submitted = vi.fn()
    const copyClicked = vi.fn()
    document.querySelector('button')!.addEventListener('click', () => {
      submitted(document.querySelector('textarea')!.value)
      window.setTimeout(() => {
        history.pushState({}, '', conversationUrl)
        const body = document.createElement('body')
        body.innerHTML = composer + '<article data-testid="conversation-turn-1" data-turn="user"><div class="prose">User prompt</div></article>'
        document.body.replaceWith(body)
        if (layout === 'thinking') {
          body.insertAdjacentHTML('beforeend', `
            <article data-turn="assistant" data-testid="conversation-turn-2">
              <div data-message-author-role="assistant" data-message-id="thought" data-turn-start-message="true">
                <div data-testid="reasoning-status" aria-busy="true">Thinking…</div>
              </div>
            </article>
          `)
        }
        if (layout === 'unrecognized') {
          body.insertAdjacentHTML('beforeend', '<article data-testid="conversation-turn-2"><div class="prose">Unknown author</div></article>')
        }
        if (layout === 'normal') {
          body.insertAdjacentHTML('beforeend', `
            <section data-testid="conversation-turn-2" data-turn="assistant">
              <div data-message-author-role="assistant"><div class="markdown"><p><strong>${renderedAnswer}</strong></p></div></div>
              <div role="group" aria-label="Message actions"><button data-testid="copy-turn-action-button">Copy</button></div>
            </section>
          `)
          body.querySelector('[data-testid="copy-turn-action-button"]')!.addEventListener('click', copyClicked)
        }
      }, 50)

      if (layout === 'thinking') {
        window.setTimeout(() => {
          document.querySelector('[data-testid="conversation-turn-2"]')!.insertAdjacentHTML('beforeend', `
            <div data-chatgpt-search-unit-key="final:assistant" data-message-id="final"><div class="prose"><p><strong>${renderedAnswer}</strong></p></div></div>
          `)
        }, 4_000)
        window.setTimeout(() => document.querySelector('[aria-busy="true"]')!.setAttribute('aria-busy', 'false'), 6_000)
      }
    })

    const pushState = history.pushState
    const replaceState = history.replaceState
    const sentMessages = () => outbound.mock.calls.map(([message]) => message)
    try {
      await import('./index')
      expect(window.top).toBe(window)
      expect(location.pathname).toBe('/')
      await deliver({ type: 'TEAM_ASSIGN_ROLE', chatId, roleId: 'chatgpt', hostTabId: chatgptTabId, storedReplies: [renderedAnswer] })
      await vi.advanceTimersByTimeAsync(0)
      expect(runtimeFrames.getByRole(chatId, 'chatgpt')).toMatchObject({ ready: true, documentId: 'chatgpt-doc' })
      expect(runtimeFrames.getByRole(chatId, 'gemini')).toMatchObject({ ready: true, documentId: 'gemini-doc' })

      const queued = await route({
        type: 'GROUP_MESSAGE_SEND', chatId, raw, targetRoleIds: ['chatgpt', 'gemini'],
        clientMessageId: 'relay-message', mode: 'sequential',
      }, {}) as { message: { id: string; seq: number } }
      const { id: messageId, seq } = queued.message
      expect(seq).toBe(1)
      await vi.advanceTimersByTimeAsync(500)
      expect(submitted).toHaveBeenCalledTimes(1)
      expect(submitted).toHaveBeenCalledWith('我：' + raw)
      expect(location.href).toBe(conversationUrl)
      expect(sendTabMessage).toHaveBeenCalledTimes(1)
      expect(sendTabMessage).toHaveBeenCalledWith(
        chatgptTabId, expect.objectContaining({ type: 'TEAM_SEND_PROMPT', messageId }), { frameId: 0, documentId: 'chatgpt-doc' },
      )
      expect(store.messagesById[messageId].deliveryStatus).toEqual({ chatgpt: 'sent', gemini: 'pending' })

      if (layout === 'unrecognized') {
        await vi.advanceTimersByTimeAsync(120_000)
        const detail = 'ChatGPT DOM: article=2 section=0 dataTurns=1 authors=0 turns=2 imgs=0 latestImgs=0 containers=0 textLength=0'
        expect(sentMessages()).toContainEqual(expect.objectContaining({ type: 'TEAM_ROLE_ERROR', reason: 'RESPONSE_NOT_FOUND', detail }))
        expect(Object.values(store.messagesById)).toContainEqual(expect.objectContaining({
          type: 'assistant', roleId: 'chatgpt', status: 'error', content: expect.stringContaining(detail),
        }))
        return
      }

      let replyAttemptId = store.rolesById.chatgpt.replyAttemptId
      if (layout === 'thinking') {
        await vi.advanceTimersByTimeAsync(5_000)
        expect(sentMessages().some(message => message.type === 'TEAM_REPLY_RECEIVED')).toBe(false)
        expect(sendTabMessage).toHaveBeenCalledTimes(1)
        replyAttemptId = 'thinking-retry'
        store.rolesById.chatgpt.replyAttemptId = replyAttemptId
        expect(await deliver({
          type: 'TEAM_SEND_PROMPT', chatId, roleId: 'chatgpt', messageId, replyAttemptId, content: '我：' + raw, isRetry: true,
        })).toMatchObject({ ok: true, skipped: true })
        expect(submitted).toHaveBeenCalledTimes(1)
      }

      await vi.advanceTimersByTimeAsync(8_000)
      const reports = sentMessages().filter(message => message.type === 'TEAM_REPLY_RECEIVED')
      expect(reports).toHaveLength(1)
      expect(reports[0]).toMatchObject({
        chatId, roleId: 'chatgpt', messageId, replyAttemptId, conversationId, conversationUrl,
        content: answer, contentFormat: 'markdown',
      })
      expect(Object.values(store.messagesById).filter(message => message.type === 'assistant')).toMatchObject([
        { roleId: 'chatgpt', sourceMessageId: messageId, content: answer, status: 'received' },
      ])
      expect(store.rolesById.chatgpt).toMatchObject({ lastConversationUrl: conversationUrl, siteHealth: { status: 'ready' } })
      expect(store.messagesById[messageId].deliveryStatus).toEqual({ chatgpt: 'received', gemini: 'sent' })
      expect(sendTabMessage).toHaveBeenCalledTimes(2)
      expect(sendTabMessage).toHaveBeenLastCalledWith(geminiTabId, expect.objectContaining({
        type: 'TEAM_SEND_PROMPT', messageId, content: '我：' + raw + '\n\nChatGPT：' + answer,
      }), { frameId: 0, documentId: 'gemini-doc' })
      expect(clipboardRead).not.toHaveBeenCalled()
      expect(copyClicked).not.toHaveBeenCalled()

      expect(await route(reports[0], sender())).toMatchObject({ ok: true, ignored: true })
      await vi.advanceTimersByTimeAsync(120_000)
      expect(sentMessages().filter(message => message.type === 'TEAM_REPLY_RECEIVED')).toHaveLength(1)
      expect(sentMessages().some(message => message.type === 'TEAM_ROLE_ERROR')).toBe(false)
      expect(sendTabMessage).toHaveBeenCalledTimes(2)
    } finally {
      history.pushState = pushState
      history.replaceState = replaceState
      history.replaceState({}, '', '/')
    }
  },
)
