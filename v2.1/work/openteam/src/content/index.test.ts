// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackgroundToRoleMessage, RoleToBackgroundMessage } from '../group/runtimeProtocol'
import type { ChatSiteAdapter } from './sites/types'

describe('content entrypoint site status heartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetModules()
    document.body.innerHTML = '<main></main>'
    delete (window as unknown as Record<string, unknown>).__OPENTEAM_LOADED__
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.resetModules()
    delete (window as unknown as Record<string, unknown>).__OPENTEAM_LOADED__
  })

  it('starts site status heartbeat inside direct role frames', async () => {
    const { sendRuntimeMessage } = await bootContentEntrypoint({ embedded: true, directEmbedded: true })

    await vi.advanceTimersByTimeAsync(5000)

    expect(sendRuntimeMessage).toHaveBeenCalledWith({
      type: 'TEAM_SITE_STATUS_UPDATE',
      siteId: 'chatgpt',
      status: 'blocked',
      detail: 'Access Denied',
    }, expect.anything())
  })

  it('reports a late composer and acknowledges prompts from a top-level tab', async () => {
    const adapter = createAdapter()
    let hasComposer = false
    adapter.hasComposer = () => hasComposer
    adapter.checkStatus = () => ({ status: hasComposer ? 'ready' : 'error', timestamp: Date.now() })
    const fillAndSend = vi.spyOn(adapter, 'fillAndSend')
    const { sendRuntimeMessage, receive } = await bootContentEntrypoint({ embedded: false, directEmbedded: false, adapter })
    const identity = { chatId: 'chat', roleId: 'role' }

    await expect(receive({ type: 'TEAM_ASSIGN_ROLE', ...identity, hostTabId: 7 })).resolves.toMatchObject({ ok: true })
    expect(sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'TEAM_ROLE_READY', ...identity, hostTabId: 7, ready: false }), expect.anything())
    hasComposer = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'TEAM_ROLE_READY', ...identity, documentId: 'test-document', ready: true }), expect.anything())
    expect(sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'TEAM_SITE_STATUS_UPDATE', status: 'ready' }), expect.anything())

    const sent = receive({ type: 'TEAM_SEND_PROMPT', ...identity, messageId: 'message', content: 'Hello' })
    await vi.advanceTimersByTimeAsync(1500)
    await expect(sent).resolves.toEqual({ ok: true, messageId: 'message' })
    expect(fillAndSend).toHaveBeenCalledWith('Hello', true)
    expect(sendRuntimeMessage).toHaveBeenCalledWith({ type: 'TEAM_SEND_ACK', ...identity, messageId: 'message' }, expect.anything())
  })

  it('coalesces prompt deliveries before and after submission even without a retry flag', async () => {
    const adapter = createAdapter()
    let finishSending!: () => void
    const fillAndSend = vi.spyOn(adapter, 'fillAndSend').mockImplementationOnce(() => new Promise(resolve => { finishSending = resolve }))
    const { receive, sendRuntimeMessage } = await bootContentEntrypoint({ embedded: false, directEmbedded: false, adapter })
    const identity = { chatId: 'chat', roleId: 'role' }
    await receive({ type: 'TEAM_ASSIGN_ROLE', ...identity, hostTabId: 7 })
    const prompt = { type: 'TEAM_SEND_PROMPT' as const, ...identity, messageId: 'one', replyAttemptId: 'one-a', content: 'First' }
    const original = receive(prompt)
    const sameAttempt = receive(prompt)
    await vi.advanceTimersByTimeAsync(100)
    const differentAttempt = receive({ ...prompt, replyAttemptId: 'one-b', isRetry: false })
    expect(fillAndSend).toHaveBeenCalledTimes(1)
    expect(sendRuntimeMessage.mock.calls.filter(([message]) => message.type === 'TEAM_SEND_ACK')).toHaveLength(0)
    finishSending()
    await expect(original).resolves.toEqual({ ok: true, messageId: 'one' })
    for (const duplicate of [sameAttempt, differentAttempt]) {
      await expect(duplicate).resolves.toEqual({ ok: true, messageId: 'one', skipped: true })
    }
    expect(sendRuntimeMessage.mock.calls.filter(([message]) => message.type === 'TEAM_SEND_ACK')).toEqual([[
      { type: 'TEAM_SEND_ACK', ...identity, messageId: 'one', replyAttemptId: 'one-a' }, expect.anything(),
    ]])

    const next = receive({ ...prompt, messageId: 'two', replyAttemptId: 'two-a', content: 'Second' })
    await vi.advanceTimersByTimeAsync(100)
    await expect(next).resolves.toMatchObject({ ok: true })
    await expect(receive({ ...prompt, replyAttemptId: 'one-c' })).resolves.toMatchObject({ skipped: true })
    expect(fillAndSend.mock.calls).toEqual([['First', true], ['Second', true]])
  })

  it('keeps an uncertain submission under observation without automatically sending it again', async () => {
    const adapter = createAdapter()
    const fillAndSend = vi.spyOn(adapter, 'fillAndSend').mockRejectedValueOnce(new Error('delivery_unknown'))
    const { receive, sendRuntimeMessage, startReplyPolling } = await bootContentEntrypoint({ embedded: false, directEmbedded: false, adapter })
    const identity = { chatId: 'chat', roleId: 'role' }
    await receive({ type: 'TEAM_ASSIGN_ROLE', ...identity, hostTabId: 7 })
    const prompt = { type: 'TEAM_SEND_PROMPT' as const, ...identity, messageId: 'one', replyAttemptId: 'one-a', content: 'First' }
    const original = receive(prompt)
    await vi.advanceTimersByTimeAsync(100)
    await expect(original).resolves.toMatchObject({ ok: false, error: 'delivery_unknown' })
    await expect(receive({ ...prompt, replyAttemptId: 'one-b', isRetry: true })).resolves.toMatchObject({ ok: false, error: 'delivery_unknown' })
    expect(fillAndSend).toHaveBeenCalledTimes(1)
    expect(startReplyPolling).toHaveBeenCalledTimes(1)
    expect(startReplyPolling).toHaveBeenCalledWith('one', 'one-a')
    expect(sendRuntimeMessage.mock.calls.some(([message]) => message.type === 'TEAM_SEND_ACK' || message.type === 'TEAM_ROLE_ERROR')).toBe(false)
  })
})

async function bootContentEntrypoint(options: { embedded: boolean; directEmbedded: boolean; adapter?: ChatSiteAdapter }) {
  const sendRuntimeMessage = vi.fn(async (_message: RoleToBackgroundMessage) => ({ ok: true, documentId: 'test-document' }))
  const startReplyPolling = vi.fn()
  const addListener = vi.fn<[listener: (message: BackgroundToRoleMessage, sender: object, respond: (response: unknown) => void) => boolean], void>()
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage: {
        addListener,
      },
    },
  })

  vi.doMock('./frameEnvironment', () => ({
    isEmbeddedFrame: () => options.embedded,
    isDirectEmbeddedFrame: () => options.directEmbedded,
  }))
  vi.doMock('./sites', () => ({
    getActiveChatSiteAdapter: () => options.adapter ?? createAdapter(),
  }))
  vi.doMock('./runtimeClient', () => ({
    contentLog: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    },
    sendRuntimeMessage,
  }))
  vi.doMock('./conversationMonitor', () => ({
    createConversationMonitor: () => ({
      reportConversationUpdate: vi.fn(),
      start: vi.fn(),
    }),
  }))
  vi.doMock('./replyObserver', () => ({
    createReplyObserver: () => ({
      capturePromptReplyBaseline: vi.fn(),
      clearPromptReplyBaseline: vi.fn(),
      clearReplyPolling: vi.fn(),
      startReplyPolling,
      startReplyReporting: vi.fn(),
      seedStoredRoleReplies: vi.fn(),
      resetForAssignedRole: vi.fn(),
    }),
  }))
  vi.doMock('./frameHandshake', () => ({
    registerFrameRoleHandshake: vi.fn(),
  }))

  await import('./index')
  return {
    sendRuntimeMessage,
    startReplyPolling,
    receive: (message: BackgroundToRoleMessage) => new Promise(resolve => addListener.mock.calls[0][0](message, {}, resolve)),
  }
}

function createAdapter(): ChatSiteAdapter {
  return {
    id: 'chatgpt',
    getConversationSnapshot: () => ({
      conversationId: 'conversation-1',
      conversationUrl: 'https://chatgpt.com/c/conversation-1',
    }),
    getConversationId: () => 'conversation-1',
    getResponseContainers: () => [],
    getAllAssistantReplies: () => [],
    readResponseText: () => '',
    findResponseContainer: () => null,
    isGenerating: () => false,
    checkStatus: () => ({
      status: 'blocked',
      detail: 'Access Denied',
      timestamp: Date.now(),
    }),
    stopGenerating: async () => false,
    fillAndSend: async () => undefined,
    collectPromptDiagnostics: () => ({}),
  }
}
