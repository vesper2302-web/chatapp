import { describe, expect, it, vi } from 'vitest'
import { createDefaultStore } from '../group/store'
import type { GroupChat, GroupRole, OpenTeamStore, OrchestrationFlow, RuntimeFrameBinding } from '../group/types'
import type { PromptDelivery } from './promptDelivery'

function createStoreWithReadyRole(): OpenTeamStore {
  const store = createDefaultStore()
  const chat: GroupChat = {
    id: 'chat-1',
    name: '架构评审',
    mode: 'independent',
    roleIds: ['role-1'],
    messageIds: [],
    nextMessageSeq: 1,
    status: 'ready',
    createdAt: 0,
    updatedAt: 0,
  }
  const role: GroupRole = {
    id: 'role-1',
    chatId: chat.id,
    name: '工程师',
    systemPrompt: '从工程角度分析问题',
    status: 'ready',
    contextCursor: 0,
    createdAt: 0,
    updatedAt: 0,
  }
  store.currentChatId = chat.id
  store.chatOrder = [chat.id]
  store.chatsById[chat.id] = chat
  store.rolesById[role.id] = role
  return store
}

function addFlow(store: OpenTeamStore, flow: Partial<OrchestrationFlow> = {}): OrchestrationFlow {
  const resolved: OrchestrationFlow = {
    id: flow.id ?? 'flow-1',
    chatId: flow.chatId ?? 'chat-1',
    name: flow.name ?? '默认编排',
    description: flow.description,
    maxRounds: flow.maxRounds ?? 1,
    maxNodeExecutions: flow.maxNodeExecutions,
    stages: flow.stages ?? [{
      id: 'stage-1',
      kind: 'roles',
      name: '执行',
      roleIds: ['role-1'],
    }],
    graph: flow.graph,
    createdAt: flow.createdAt ?? 1,
    updatedAt: flow.updatedAt ?? 1,
  }
  store.orchestrationFlowsById[resolved.id] = resolved
  store.orchestrationFlowOrderByChatId[resolved.chatId] ??= []
  store.orchestrationFlowOrderByChatId[resolved.chatId].push(resolved.id)
  return resolved
}

describe('background message handlers', () => {
  it('probes a sent original without an error bubble, releases the queue and ignores the late duplicate', async () => {
    vi.resetModules()
    const store = createStoreWithReadyRole()
    const role = store.rolesById['role-1']
    Object.assign(role, { chatSite: 'gemini', promptMode: 'relay', geminiConversationId: 'conversation' })
    vi.doMock('./storeAccess', async original => ({
      ...await original<typeof import('./storeAccess')>(),
      mutateStore: async (fn: (draft: OpenTeamStore) => unknown) => ({ store, result: await fn(store) }),
    }))
    const { createMessageHandlers } = await import('./messageHandlers')
    vi.useFakeTimers()
    try {
      const sendPrompt = vi.fn()
      const sendRoleMessage = vi.fn()
      let counter = 0
      const routes = createMessageHandlers({
        sendPrompt, sendRoleMessage, broadcastStoreUpdated: vi.fn(), sendError: vi.fn(),
        getChatStatusFromRoles: () => 'ready', now: Date.now, newId: prefix => prefix + ++counter,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
        runtimeFrames: { bind: vi.fn(), getByAddress: vi.fn(), getByRole: (chatId, roleId) =>
          ({ chatId, roleId, tabId: 1, frameId: 0, ready: true, lastSeenAt: 0 }) },
      })
      const call = (type: string, params: Record<string, unknown>) =>
        routes.find(r => r.type === type)!.handler({ type, chatId: role.chatId, roleId: role.id, ...params }, {})
      const send = async (raw: string) => {
        const r = await call('GROUP_MESSAGE_SEND', { targetRoleIds: [role.id], clientMessageId: raw, raw }) as { message: { id: string } }
        await vi.advanceTimersByTimeAsync(0)
        return r.message.id
      }
      const messageId = await send('第一轮请接着聊')
      const replyAttemptId = role.replyAttemptId
      const next = await send('第二轮另一个问题')
      expect(store.messagesById[next].deliveryStatus?.[role.id]).toBe('pending')
      sendRoleMessage.mockResolvedValueOnce({ ok: false, error: 'role_busy' })
      await expect(call('GROUP_MESSAGE_RESYNC_REPLY', { messageId })).rejects.toThrow('role_busy')
      expect(store.chatsById[role.chatId].messageIds).toHaveLength(2)
      expect(sendPrompt).toHaveBeenCalledTimes(1)
      sendRoleMessage.mockImplementationOnce(async (_tab, _frame, request) => {
        expect(request.sourceMessageId).toBe(messageId)
        expect(request.geminiRelay.prompt).toBe('第一轮请接着聊')
        return call('TEAM_ROLE_REPLY_RESYNC', { messageId: request.messageId, content: '原来的回答' })
      })
      expect(await call('GROUP_MESSAGE_RESYNC_REPLY', { messageId })).toMatchObject({ message: { sourceMessageId: messageId, status: 'received' } })
      await vi.advanceTimersByTimeAsync(0)
      expect(sendPrompt).toHaveBeenCalledTimes(2)
      expect(role.lastPromptMessageId).toBe(next)
      expect(await call('TEAM_ROLE_REPLY', { messageId, replyAttemptId, content: '重复到达' })).toMatchObject({ ignored: true })
      await call('GROUP_MESSAGE_RESYNC_REPLY', { messageId })
      expect(sendRoleMessage).toHaveBeenCalledTimes(2)
      expect(store.chatsById[role.chatId].messageIds).toHaveLength(3)
      await vi.advanceTimersByTimeAsync(240000)
      await call('TEAM_ROLE_STATUS', { messageId: next, replyAttemptId: role.replyAttemptId, status: 'generating' })
      await vi.advanceTimersByTimeAsync(360000)
      expect(role.lastPromptMessageId).toBeUndefined()
      expect(store.messagesById[next].deliveryStatus?.[role.id]).toBe('delivery_unknown')
    } finally {
      vi.useRealTimers()
      vi.doUnmock('./storeAccess')
    }
  })
  it('lets an available named role bypass a blocked relay and expires the blocked queue', async () => {
    vi.resetModules()
    const store = createStoreWithReadyRole()
    const first = store.rolesById['role-1']
    const second = { ...first, id: 'role-2', chatSite: 'gemini' as const }
    store.rolesById[second.id] = second
    store.chatsById[first.chatId].roleIds.push(second.id)
    vi.doMock('./storeAccess', async importOriginal => ({
      ...await importOriginal<typeof import('./storeAccess')>(),
      mutateStore: async (mutate: (draft: OpenTeamStore) => unknown) => ({ store, result: await mutate(store) }),
    }))
    const { createMessageHandlers } = await import('./messageHandlers')
    const sendPrompt = vi.fn()
    let counter = 0
    vi.useFakeTimers()
    try {
      const routes = createMessageHandlers({
        sendPrompt, broadcastStoreUpdated: vi.fn(), sendError: vi.fn(), sendRoleMessage: vi.fn(),
        getChatStatusFromRoles: () => 'ready', now: Date.now, newId: prefix => `${prefix}-${++counter}`,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
        runtimeFrames: { bind: vi.fn(), getByAddress: vi.fn(), getByRole: (chatId, roleId) =>
          ({ chatId, roleId, tabId: 1, frameId: 0, ready: roleId === second.id, lastSeenAt: 0 }) },
      })
      const send = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')!.handler
      const base = { type: 'GROUP_MESSAGE_SEND', chatId: first.chatId, raw: 'test' }
      const blocked = await send({ ...base, targetRoleIds: [first.id, second.id], mode: 'sequential', clientMessageId: 'relay' }, {}) as { message: { id: string } }
      const named = await send({ ...base, targetRoleIds: [second.id], mode: 'parallel', clientMessageId: 'named' }, {}) as { message: { id: string } }
      await vi.advanceTimersByTimeAsync(0)
      expect(sendPrompt).toHaveBeenCalledTimes(1)
      expect(sendPrompt.mock.calls[0][0]).toMatchObject({ roleId: second.id, message: { messageId: named.message.id } })
      expect(store.messagesById[named.message.id].deliveryStatus).toEqual({ [second.id]: 'sent' })
      expect(store.messagesById[blocked.message.id].deliveryStatus).toEqual({ [first.id]: 'pending', [second.id]: 'pending' })

      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(store.messagesById[blocked.message.id].deliveryStatus).toEqual({ [first.id]: 'error', [second.id]: 'error' })
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(store.messagesById[named.message.id].deliveryStatus).toEqual({ [second.id]: 'delivery_unknown' })
      expect(store.rolesById[second.id].lastPromptMessageId).toBeUndefined()
      const following = await send({ ...base, targetRoleIds: [second.id], clientMessageId: 'following' }, {}) as { message: { id: string } }
      await vi.advanceTimersByTimeAsync(0)
      expect(store.messagesById[following.message.id].deliveryStatus).toEqual({ [second.id]: 'sent' })
      expect(sendPrompt).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
      vi.doUnmock('./storeAccess')
    }
  })

  it('persists idempotency and sends sequential relay roles only after the matching reply', async () => {
    vi.resetModules()
    const store = createStoreWithReadyRole()
    const first = store.rolesById['role-1']
    const second: GroupRole = { ...first, id: 'role-2', name: 'Reviewer', promptMode: 'relay' }
    store.rolesById[second.id] = second
    store.chatsById[first.chatId].roleIds.push(second.id)
    vi.doMock('./storeAccess', async importOriginal => ({
      ...await importOriginal<typeof import('./storeAccess')>(),
      mutateStore: async (mutate: (draft: OpenTeamStore) => unknown) => ({ store, result: await mutate(store) }),
    }))
    vi.doMock('../group/store', async importOriginal => ({
      ...await importOriginal<typeof import('../group/store')>(),
      loadStore: async () => store,
    }))
    const { createMessageHandlers } = await import('./messageHandlers')
    let counter = 0
    let finishFirstDelivery!: () => void
    let failSecondDelivery!: (error: Error) => void
    const sendPrompt = vi.fn<[PromptDelivery], Promise<void>>()
      .mockImplementationOnce(() => new Promise(resolve => { finishFirstDelivery = resolve }))
      .mockImplementationOnce(() => new Promise((_, reject) => { failSecondDelivery = reject }))
    const sendError = vi.fn()
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() }
    const routes = createMessageHandlers({
      sendPrompt, broadcastStoreUpdated: vi.fn(), sendError, sendRoleMessage: vi.fn(),
      getChatStatusFromRoles: () => 'ready', now: () => 100, newId: prefix => `${prefix}-${++counter}`,
      log,
      runtimeFrames: { bind: vi.fn(), getByAddress: vi.fn(), getByRole: (chatId, roleId) => ({ chatId, roleId, tabId: 1, frameId: 2, ready: true, lastSeenAt: 0 }) },
    })
    const send = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')!.handler
    const reply = routes.find(route => route.type === 'TEAM_ROLE_REPLY')!.handler
    const ack = routes.find(route => route.type === 'TEAM_SEND_ACK')!.handler
    const error = routes.find(route => route.type === 'TEAM_ROLE_ERROR')!.handler
    const retry = routes.find(route => route.type === 'GROUP_ROLE_RETRY_REPLY')!.handler
    const advance = routes.find(route => route.type === 'GROUP_CLIENT_DELIVERY_ADVANCE')!.handler
    const input = { type: 'GROUP_MESSAGE_SEND', chatId: first.chatId, raw: '  verbatim @all  ', targetRoleIds: [first.id, second.id], clientMessageId: 'client-1', publishBeforeRelay: true }
    const [response, duplicate] = await Promise.all([send(input, {}), send(input, {})]) as Array<{ message: { id: string } }>
    expect(duplicate.message.id).toBe(response.message.id)
    await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(1))
    const firstAttempt = { chatId: first.chatId, roleId: first.id, messageId: response.message.id, replyAttemptId: sendPrompt.mock.calls[0][0].message.replyAttemptId }
    expect(await send(input, {})).toMatchObject({ message: { id: response.message.id } })
    await expect(send({ ...input, raw: 'changed' }, {})).rejects.toThrow('idempotency_conflict')
    const release = { chatId: first.chatId, messageId: response.message.id, count: 2 }
    await expect(advance(release, {})).rejects.toThrow('invalid_request')
    await ack({ ...firstAttempt, roleId: second.id }, {})
    expect(store.messagesById[response.message.id].deliveryStatus).toEqual({ [first.id]: 'dispatching', [second.id]: 'pending' })
    await reply({ chatId: first.chatId, roleId: first.id, messageId: 'other', content: 'unrelated' }, {})
    await reply({ ...firstAttempt, replyAttemptId: 'stale', content: 'stale answer' }, {})
    expect(sendPrompt).toHaveBeenCalledTimes(1)
    await reply({ ...firstAttempt, content: 'First answer' }, {})
    expect(sendPrompt).toHaveBeenCalledTimes(1)
    await Promise.all([advance(release, {}), advance(release, {}), send(input, {})])
    await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(2))
    expect(sendPrompt.mock.calls[1][0]).toMatchObject({
      roleId: second.id,
      message: { messageId: response.message.id, content: '我：  verbatim @all  \n\n工程师：First answer' },
    })
    const secondAttempt = { ...firstAttempt, roleId: second.id, replyAttemptId: sendPrompt.mock.calls[1][0].message.replyAttemptId }
    await ack({ ...secondAttempt, replyAttemptId: firstAttempt.replyAttemptId }, {})
    await error({ ...firstAttempt, reason: 'RESPONSE_NOT_FOUND' }, {})
    await ack(firstAttempt, {})
    finishFirstDelivery()
    expect(sendError).not.toHaveBeenCalled()
    expect(store.messagesById[response.message.id].deliveryStatus).toEqual({ [first.id]: 'received', [second.id]: 'dispatching' })
    await ack(secondAttempt, {})
    expect(store.messagesById[response.message.id].deliveryStatus?.[second.id]).toBe('sent')
    failSecondDelivery(new Error('message port closed'))
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith('delivery:error', expect.objectContaining({
      roleId: second.id, reason: 'delivery_unknown',
    })))
    expect(store.messagesById[response.message.id].deliveryStatus?.[second.id]).toBe('sent')
    await error({ ...secondAttempt, reason: 'RESPONSE_NOT_FOUND' }, {})
    const history = () => store.chatsById[first.chatId].messageIds
    const failedId = history().slice(-1)[0]
    expect(store.messagesById[failedId]).toMatchObject({ type: 'assistant', roleId: second.id, status: 'error' })
    await retry({ chatId: first.chatId, roleId: second.id, messageId: failedId }, {})
    expect(store.messagesById[failedId]?.status).toBe('error')
    expect(store.messagesById[response.message.id].deliveryStatus?.[second.id]).toBe('sent')
    expect(sendPrompt.mock.calls[2][0].message).toMatchObject({ messageId: response.message.id, manualRetry: true })
    const retryAttempt = { ...secondAttempt, replyAttemptId: sendPrompt.mock.calls[2][0].message.replyAttemptId }
    await reply({ ...secondAttempt, content: 'Late reply from the old attempt' }, {})
    await reply({ ...retryAttempt, content: 'Second answer' }, {})
    await reply({ ...retryAttempt, content: 'Duplicate second answer' }, {})
    await send(input, {})
    expect(store.messagesById[response.message.id].deliveryStatus).toEqual({ [first.id]: 'received', [second.id]: 'received' })
    expect(store.chatsById[first.chatId].messageIds).toHaveLength(3)
    expect(sendPrompt).toHaveBeenCalledTimes(3)
    expect(sendError.mock.calls).toEqual([['RESPONSE_NOT_FOUND']])
    expect(store.messagesById[failedId]).toBeUndefined()
    expect(store.messagesById[history().slice(-1)[0]]?.content).toBe('Second answer')
    vi.doUnmock('../group/store')
    vi.doUnmock('./storeAccess')
  })

  it('exposes group message route and sends prompts through injected delivery', async () => {
    vi.resetModules()
    let draftStore: OpenTeamStore | undefined
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const store = createStoreWithReadyRole()
          const result = await mutator(store)
          draftStore = store
          return { store, result }
        }),
      }
    })

    const { MESSAGE_ROUTE_TYPES, createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 }
    const broadcastStoreUpdated = vi.fn()
    const sendPrompt = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated,
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt,
    })

    expect(MESSAGE_ROUTE_TYPES).toEqual([
      'GROUP_ROLE_RETRY_REPLY',
      'GROUP_ROLE_STOP_REPLY',
      'GROUP_NOTE_SAVE',
      'GROUP_MESSAGE_HIGHLIGHT_CREATE',
      'GROUP_MESSAGE_RESYNC_REPLY',
      'GROUP_MESSAGE_SEND',
      'GROUP_CLIENT_DELIVERY_ADVANCE',
      'TEAM_FRAME_ROLE_READY',
      'TEAM_ROLE_READY',
      'TEAM_ROLE_CONVERSATION_UPDATED',
      'TEAM_SEND_ACK',
      'TEAM_ROLE_STATUS',
      'TEAM_SITE_STATUS_UPDATE',
      'TEAM_ROLE_REPLY',
      'TEAM_REPLY_RECEIVED',
      'TEAM_ROLE_REPLY_RESYNC',
      'TEAM_ROLE_ERROR',
    ])
    expect(routes.map(route => route.type)).toEqual(MESSAGE_ROUTE_TYPES)

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 帮我评审一下' }, {})

    expect(response).toMatchObject({
      ok: true,
      message: {
        id: 'msg-1',
        chatId: 'chat-1',
        content: '帮我评审一下',
        targetRoleIds: ['role-1'],
        mentionsAll: true,
        deliveryStatus: { 'role-1': 'pending' },
      },
      deliveries: [{ roleId: 'role-1' }],
    })
    expect(sendPrompt).toHaveBeenCalledWith(expect.objectContaining({
      roleId: 'role-1',
      tabId: 101,
      frameId: 7,
      message: expect.objectContaining({
        type: 'TEAM_SEND_PROMPT',
        chatId: 'chat-1',
        roleId: 'role-1',
        messageId: 'msg-1',
        replyAttemptId: 'attempt-1',
        includesPersona: true,
        content: expect.stringContaining('帮我评审一下'),
      }),
    }))
    expect(draftStore?.rolesById['role-1']).toMatchObject({
      status: 'thinking',
      lastPromptMessageId: 'msg-1',
      replyAttemptId: 'attempt-1',
    })
    expect(broadcastStoreUpdated).toHaveBeenCalledWith(expect.objectContaining({
      messagesById: expect.objectContaining({ 'msg-1': expect.any(Object) }),
    }))
  })

  it('allows @all delivery when manual mention routing is required', async () => {
    vi.resetModules()
    let draftStore: OpenTeamStore | undefined
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const store = createStoreWithReadyRole()
          store.chatsById['chat-1'].requireManualMention = true
          const result = await mutator(store)
          draftStore = store
          return { store, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 }
    const sendPrompt = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt,
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 帮我评审一下' }, {})

    expect(response).toMatchObject({
      ok: true,
      message: {
        content: '帮我评审一下',
        targetRoleIds: ['role-1'],
        mentionsAll: true,
        deliveryStatus: { 'role-1': 'pending' },
      },
      deliveries: [{ roleId: 'role-1' }],
    })
    expect(sendPrompt).toHaveBeenCalled()
    expect(draftStore?.messagesById['msg-1']).toMatchObject({
      targetRoleIds: ['role-1'],
      status: 'pending',
    })
  })

  it('sends no-mention collaborative messages to all roles when manual mention routing is off', async () => {
    vi.resetModules()
    let draftStore: OpenTeamStore | undefined
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const store = createStoreWithReadyRole()
          store.chatsById['chat-1'].mode = 'collaborative'
          store.chatsById['chat-1'].requireManualMention = false
          const result = await mutator(store)
          draftStore = store
          return { store, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 }
    const sendPrompt = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt,
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '帮我评审一下' }, {})

    expect(response).toMatchObject({
      ok: true,
      message: {
        content: '帮我评审一下',
        targetRoleIds: ['role-1'],
        deliveryStatus: { 'role-1': 'pending' },
      },
      deliveries: [{ roleId: 'role-1' }],
    })
    expect(sendPrompt).toHaveBeenCalled()
    expect(draftStore?.rolesById['role-1']).toMatchObject({
      status: 'thinking',
      lastPromptMessageId: 'msg-1',
      replyAttemptId: 'attempt-1',
    })
  })

  it('stores no-mention collaborative messages by default without triggering roles', async () => {
    vi.resetModules()
    let draftStore: OpenTeamStore | undefined
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const store = createStoreWithReadyRole()
          store.chatsById['chat-1'].mode = 'collaborative'
          const result = await mutator(store)
          draftStore = store
          return { store, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const sendPrompt = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt,
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '先记录这个背景' }, {})

    expect(response).toMatchObject({
      ok: true,
      message: {
        content: '先记录这个背景',
        targetRoleIds: [],
        status: 'received',
      },
      deliveries: [],
    })
    expect(sendPrompt).not.toHaveBeenCalled()
    expect(draftStore?.rolesById['role-1'].status).toBe('ready')
  })

  it('starts the default orchestration flow from an @编排 chat message', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    addFlow(startingStore)
    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const sendPrompt = vi.fn()
    const counters = new Map<string, number>()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      getChatStatusFromRoles: () => 'running',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => {
        const next = (counters.get(prefix) ?? 0) + 1
        counters.set(prefix, next)
        return `${prefix}-${next}`
      }),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => ({ chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 100 })),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt,
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@编排 请做方案' }, {}) as { ok: boolean; run: { id: string; flowId: string }; store: OpenTeamStore }

    expect(response.ok).toBe(true)
    expect(response.run.flowId).toBe('flow-1')
    expect(response.store.messagesById['msg-1']).toMatchObject({
      content: '请做方案',
      orchestrationKind: 'task',
      orchestrationRunId: response.run.id,
    })
    expect(sendPrompt).toHaveBeenCalledWith(expect.objectContaining({
      roleId: 'role-1',
      tabId: 101,
      frameId: 7,
      message: expect.objectContaining({
        type: 'TEAM_SEND_PROMPT',
        chatId: 'chat-1',
        roleId: 'role-1',
      }),
    }))
  })

  it('starts a named orchestration flow from an @编排:name chat message', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    addFlow(startingStore, { id: 'flow-default', name: '默认编排' })
    addFlow(startingStore, { id: 'flow-review', name: '代码评审' })
    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const counters = new Map<string, number>()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      getChatStatusFromRoles: () => 'running',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => {
        const next = (counters.get(prefix) ?? 0) + 1
        counters.set(prefix, next)
        return `${prefix}-${next}`
      }),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => ({ chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 100 })),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@编排:代码评审 请评审' }, {}) as { ok: boolean; run: { flowId: string } }

    expect(response.run.flowId).toBe('flow-review')
  })

  it('fails clearly when an @编排:name chat message has no matching flow', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    addFlow(startingStore, { id: 'flow-default', name: '默认编排' })
    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => undefined),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')

    await expect(sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@编排:不存在 请评审' }, {}))
      .rejects.toThrow('找不到名为“不存在”的编排流程')
  })

  it('ignores role status messages without identity instead of surfacing a delivery error', async () => {
    vi.resetModules()
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const store = createStoreWithReadyRole()
          const result = await mutator(store)
          return { store, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() }
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      getChatStatusFromRoles: () => 'ready',
      log,
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(() => undefined),
        getByRole: vi.fn(),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
    })

    const statusRoute = routes.find(route => route.type === 'TEAM_ROLE_STATUS')
    const response = await statusRoute?.handler({ type: 'TEAM_ROLE_STATUS', status: 'idle' }, { tab: { id: 101 } as chrome.tabs.Tab, frameId: 7 }) as { ok: boolean; error: string }

    expect(response).toMatchObject({ ok: false, error: '缺少 chatId/roleId，已忽略状态更新' })
    expect(log.warn).toHaveBeenCalledWith('role-status:missing-identity', expect.objectContaining({ runtimeStatus: 'idle' }))
  })

  it('stores site health updates from a bound role frame', async () => {
    vi.resetModules()
    let currentStore = createStoreWithReadyRole()
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 1 }
    const broadcastStoreUpdated = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated,
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(() => binding),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
    })

    const healthRoute = routes.find(route => route.type === 'TEAM_SITE_STATUS_UPDATE')
    const response = await healthRoute?.handler({
      type: 'TEAM_SITE_STATUS_UPDATE',
      siteId: 'chatgpt',
      status: 'blocked',
      detail: 'Access Denied',
    }, {
      tab: { id: 101 } as chrome.tabs.Tab,
      frameId: 7,
      url: 'https://chatgpt.com/c/test',
    }) as { ok: boolean; store: OpenTeamStore }

    expect(response.ok).toBe(true)
    expect((response.store.rolesById['role-1'] as { siteHealth?: unknown }).siteHealth).toEqual({
      siteId: 'chatgpt',
      status: 'blocked',
      detail: 'Access Denied',
      updatedAt: 100,
    })
    expect(broadcastStoreUpdated).toHaveBeenCalledWith(response.store)
  })

  it('requests role recovery during ordinary message delivery retries', async () => {
    vi.resetModules()
    const testStore = createStoreWithReadyRole()
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(testStore)
          return { store: testStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 }
    const sendPrompt = vi
      .fn()
      .mockRejectedValueOnce(new Error('人员 iframe 尚未就绪，请先恢复人员'))
      .mockResolvedValueOnce(undefined)
    const requestRoleRecovery = vi.fn(async () => true)
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt,
      requestRoleRecovery,
      waitForRetry: vi.fn(async () => undefined),
      deliveryRetryDelaysMs: [1],
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 继续发送' }, {}) as { ok: boolean }

    expect(response.ok).toBe(true)
    expect(sendPrompt).toHaveBeenCalledTimes(2)
    expect(requestRoleRecovery).toHaveBeenCalledWith('chat-1', 'role-1', '人员 iframe 尚未就绪，请先恢复人员')
  })

  it('skips the OpenTeam persona when sending a first prompt to a ChatGPT GPTs role', async () => {
    vi.resetModules()
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const store = createStoreWithReadyRole()
          store.rolesById['role-1'].chatSite = 'chatgpt'
          store.rolesById['role-1'].chatGptGptsUrl = 'https://chatgpt.com/g/g-coach'
          const result = await mutator(store)
          return { store, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 }
    const sendPrompt = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt,
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 帮我评审一下' }, {})

    expect(sendPrompt).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.objectContaining({
        includesPersona: false,
        content: expect.not.stringContaining('从工程角度分析问题'),
      }),
    }))
  })

  it('stores no-mention messages without delivering prompts to group roles', async () => {
    vi.resetModules()
    let draftStore: OpenTeamStore | undefined
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const store = createStoreWithReadyRole()
          const result = await mutator(store)
          draftStore = store
          return { store, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 }
    const broadcastStoreUpdated = vi.fn()
    const sendPrompt = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated,
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt,
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '先记一下这个背景' }, {})

    expect(response).toMatchObject({
      ok: true,
      message: {
        id: 'msg-1',
        chatId: 'chat-1',
        content: '先记一下这个背景',
        targetRoleIds: [],
        status: 'received',
        deliveryStatus: {},
      },
      deliveries: [],
    })
    expect(sendPrompt).not.toHaveBeenCalled()
    expect(draftStore?.rolesById['role-1']?.status).toBe('ready')
    expect(draftStore?.rolesById['role-1']?.lastPromptMessageId).toBeUndefined()
    expect(draftStore?.rolesById['role-1']?.replyAttemptId).toBeUndefined()
    expect(broadcastStoreUpdated).toHaveBeenCalledWith(expect.objectContaining({
      messagesById: expect.objectContaining({ 'msg-1': expect.any(Object) }),
    }))
  })

  it('retries transient site prompt delivery failures before marking the role failed', async () => {
    vi.resetModules()
    let currentStore = createStoreWithReadyRole()
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 }
    const sendPrompt = vi.fn(async () => {
      if (sendPrompt.mock.calls.length < 3) throw new Error('编辑框暂不可用')
    })
    const sendError = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      deliveryRetryDelaysMs: [0, 0],
      getChatStatusFromRoles: () => 'running',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError,
      sendPrompt,
      waitForRetry: vi.fn(async () => undefined),
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 继续发送' }, {}) as { ok: boolean }

    expect(response.ok).toBe(true)
    expect(sendPrompt).toHaveBeenCalledTimes(3)
    expect(sendError).not.toHaveBeenCalled()
    expect(currentStore.rolesById['role-1']).toMatchObject({
      status: 'thinking',
      lastPromptMessageId: 'msg-1',
      replyAttemptId: 'attempt-1',
    })
    expect(currentStore.messagesById['msg-1']).toMatchObject({
      status: 'pending',
      deliveryStatus: { 'role-1': 'pending' },
    })
  })

  it('marks a site delivery failed only after retry attempts are exhausted', async () => {
    vi.resetModules()
    let currentStore = createStoreWithReadyRole()
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 }
    const sendPrompt = vi.fn(async () => {
      throw new Error('发送按钮不可用')
    })
    const sendError = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      deliveryRetryDelaysMs: [0, 0],
      getChatStatusFromRoles: () => 'error',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError,
      sendPrompt,
      waitForRetry: vi.fn(async () => undefined),
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 继续发送' }, {})

    expect(sendPrompt).toHaveBeenCalledTimes(3)
    expect(sendError).toHaveBeenCalledWith('发送按钮不可用')
    expect(currentStore.rolesById['role-1'].status).toBe('error')
    expect(currentStore.rolesById['role-1'].lastPromptMessageId).toBeUndefined()
    expect(currentStore.messagesById['msg-1']).toMatchObject({
      status: 'error',
      deliveryStatus: { 'role-1': 'error' },
    })
  })

  it('does not block other site roles while one role delivery is still pending', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.chatsById['chat-1'].roleIds = ['role-1', 'role-2']
    startingStore.rolesById['role-2'] = {
      ...startingStore.rolesById['role-1'],
      id: 'role-2',
      name: '产品经理',
    }
    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const bindingsByRole: Record<string, RuntimeFrameBinding> = {
      'role-1': { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 },
      'role-2': { chatId: 'chat-1', roleId: 'role-2', tabId: 102, frameId: 8, ready: true, lastSeenAt: 0 },
    }
    let releaseRoleOneDelivery!: () => void
    const roleOneDeliveryPending = new Promise<void>(resolve => {
      releaseRoleOneDelivery = resolve
    })
    const sendPrompt = vi.fn(async delivery => {
      if (delivery.roleId === 'role-1') await roleOneDeliveryPending
    })
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      deliveryRetryDelaysMs: [100],
      getChatStatusFromRoles: () => 'running',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-${prefix === 'attempt' ? sendPrompt.mock.calls.length + 1 : 1}`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn((_chatId: string, roleId: string) => bindingsByRole[roleId]),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt,
      waitForRetry: vi.fn(async () => undefined),
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const responsePromise = sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 继续发送' }, {}) as Promise<{ ok: boolean }>
    for (let index = 0; index < 10; index += 1) {
      if (sendPrompt.mock.calls.some(call => call[0].roleId === 'role-2')) break
      await Promise.resolve()
    }

    expect(sendPrompt.mock.calls.some(call => call[0].roleId === 'role-2')).toBe(true)
    releaseRoleOneDelivery()
    const response = await responsePromise

    expect(response.ok).toBe(true)
    expect(sendPrompt.mock.calls.map(call => call[0].roleId)).toEqual(['role-1', 'role-2'])
  })

  it('retries an active site prompt after a runtime timeout before marking the role failed', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.chatsById['chat-1'].messageIds = ['msg-1']
    startingStore.chatsById['chat-1'].nextMessageSeq = 2
    startingStore.chatsById['chat-1'].status = 'running'
    startingStore.messagesById['msg-1'] = {
      id: 'msg-1',
      chatId: 'chat-1',
      seq: 1,
      type: 'user',
      content: '请分析',
      targetRoleIds: ['role-1'],
      createdAt: 1,
      status: 'sent',
      deliveryStatus: { 'role-1': 'sent' },
    }
    startingStore.rolesById['role-1'].status = 'thinking'
    startingStore.rolesById['role-1'].lastPromptMessageId = 'msg-1'
    startingStore.rolesById['role-1'].replyAttemptId = 'attempt-old'

    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const binding: RuntimeFrameBinding = { chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 0 }
    const sendPrompt = vi.fn()
    const sendError = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      deliveryRetryDelaysMs: [],
      getChatStatusFromRoles: () => 'running',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => prefix === 'attempt' ? 'attempt-retry' : `${prefix}-1`),
      now: vi.fn(() => 200),
      roleErrorRetryDelaysMs: [0],
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => binding),
      },
      sendRoleMessage: vi.fn(),
      sendError,
      sendPrompt,
      waitForRetry: vi.fn(async () => undefined),
    })

    const errorRoute = routes.find(route => route.type === 'TEAM_ROLE_ERROR')
    const response = await errorRoute?.handler({
      type: 'TEAM_ROLE_ERROR',
      chatId: 'chat-1',
      roleId: 'role-1',
      messageId: 'msg-1',
      replyAttemptId: 'attempt-old',
      reason: '等待 chatgpt 回复超时（120 秒）',
    }, {}) as { ok: boolean; store: OpenTeamStore }

    expect(response.ok).toBe(true)
    expect(sendPrompt).toHaveBeenCalledTimes(1)
    expect(sendPrompt).toHaveBeenCalledWith(expect.objectContaining({
      roleId: 'role-1',
      message: expect.objectContaining({
        messageId: 'msg-1',
        replyAttemptId: 'attempt-retry',
        content: expect.stringContaining('请分析'),
      }),
    }))
    expect(sendError).not.toHaveBeenCalled()
    expect(currentStore.rolesById['role-1']).toMatchObject({
      status: 'thinking',
      lastPromptMessageId: 'msg-1',
      replyAttemptId: 'attempt-retry',
    })
    expect(currentStore.messagesById['msg-1']).toMatchObject({
      status: 'pending',
      deliveryStatus: { 'role-1': 'pending' },
    })
  })

  it('delivers external model roles through the API runtime without requiring an iframe', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.settings.externalModelOrder = ['model-1']
    startingStore.settings.externalModelsById = {
      'model-1': {
        id: 'model-1',
        name: '本地模型',
        format: 'openai',
        baseUrl: 'https://api.example.test/v1',
        apiKey: 'sk-test',
        modelName: 'local-chat-model',
        createdAt: 1,
        updatedAt: 1,
      },
    }
    startingStore.rolesById['role-1'].modelSource = 'external'
    startingStore.rolesById['role-1'].externalModelId = 'model-1'
    delete startingStore.rolesById['role-1'].chatSite

    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const getByRole = vi.fn(() => undefined)
    const externalModelClient = {
      complete: vi.fn(async () => ({ content: 'API 回复内容' })),
    }
    const broadcastStoreUpdated = vi.fn()
    let messageIdSeq = 0
    const routes = createMessageHandlers({
      broadcastStoreUpdated,
      externalModelClient,
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => prefix === 'msg' ? `${prefix}-${++messageIdSeq}` : `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole,
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 用 API 回答' }, {})

    expect(response).toMatchObject({
      ok: true,
      deliveries: [{ roleId: 'role-1', modelSource: 'external' }],
    })
    expect(getByRole).not.toHaveBeenCalledWith('chat-1', 'role-1')
    expect(externalModelClient.complete).toHaveBeenCalledWith(expect.objectContaining({
      model: expect.objectContaining({ id: 'model-1', modelName: 'local-chat-model' }),
      prompt: expect.stringContaining('用 API 回答'),
    }))
    expect(broadcastStoreUpdated).toHaveBeenLastCalledWith(expect.objectContaining({
      messagesById: expect.objectContaining({
        'msg-1': expect.objectContaining({ status: 'received' }),
        'msg-2': expect.objectContaining({
          type: 'assistant',
          content: 'API 回复内容',
          roleId: 'role-1',
        }),
      }),
    }))
  })

  it('streams external model replies into a pending assistant message', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.settings.externalModelOrder = ['model-1']
    startingStore.settings.externalModelsById = {
      'model-1': {
        id: 'model-1',
        name: '流式模型',
        format: 'openai',
        baseUrl: 'https://api.example.test/v1',
        apiKey: 'sk-test',
        modelName: 'local-chat-model',
        createdAt: 1,
        updatedAt: 1,
      },
    }
    startingStore.rolesById['role-1'].modelSource = 'external'
    startingStore.rolesById['role-1'].externalModelId = 'model-1'

    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const externalModelClient = {
      stream: vi.fn(async function* () {
        yield '第一段'
        yield '第二段'
      }),
    }
    const broadcasts: OpenTeamStore[] = []
    let messageIdSeq = 0
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(async (store: OpenTeamStore) => {
        broadcasts.push(structuredClone(store))
      }),
      externalModelClient: externalModelClient as never,
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => prefix === 'msg' ? `${prefix}-${++messageIdSeq}` : `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => undefined),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 流式回答' }, {}) as { store: OpenTeamStore } | undefined

    expect(externalModelClient.stream).toHaveBeenCalledWith(expect.objectContaining({
      model: expect.objectContaining({ id: 'model-1' }),
      prompt: expect.stringContaining('流式回答'),
    }))
    expect(broadcasts.some(store => store.messagesById['msg-2']?.status === 'pending')).toBe(true)
    expect(broadcasts.some(store => store.messagesById['msg-2']?.content === '第一段')).toBe(true)
    const finalStore = broadcasts[broadcasts.length - 1]
    expect(finalStore?.messagesById['msg-2']).toMatchObject({
      type: 'assistant',
      content: '第一段第二段',
      status: 'received',
      roleId: 'role-1',
    })
    expect(finalStore?.messagesById['msg-1']).toMatchObject({
      status: 'received',
      deliveryStatus: { 'role-1': 'received' },
    })
    expect(response?.store.messagesById['msg-2']).toMatchObject({
      content: '第一段第二段',
      status: 'received',
    })
    expect(response?.store.rolesById['role-1']).toMatchObject({ status: 'ready' })
  })

  it('retries external model failures before content starts and keeps one assistant placeholder', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.settings.externalModelOrder = ['model-1']
    startingStore.settings.externalModelsById = {
      'model-1': {
        id: 'model-1',
        name: 'API 模型',
        format: 'openai',
        baseUrl: 'https://api.example.test/v1',
        apiKey: 'sk-test',
        modelName: 'local-chat-model',
        createdAt: 1,
        updatedAt: 1,
      },
    }
    startingStore.rolesById['role-1'].modelSource = 'external'
    startingStore.rolesById['role-1'].externalModelId = 'model-1'

    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const externalModelClient = {
      complete: vi.fn(async () => {
        if (externalModelClient.complete.mock.calls.length === 1) throw new Error('网络暂时不可用')
        return { content: '重试后的 API 回复' }
      }),
    }
    let messageIdSeq = 0
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      externalModelClient,
      externalModelRetryDelaysMs: [0],
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => prefix === 'msg' ? `${prefix}-${++messageIdSeq}` : `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => undefined),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
      waitForRetry: vi.fn(async () => undefined),
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const response = await sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 用 API 回答' }, {}) as { store: OpenTeamStore }

    expect(externalModelClient.complete).toHaveBeenCalledTimes(2)
    expect(response.store.chatsById['chat-1'].messageIds).toEqual(['msg-1', 'msg-2'])
    expect(response.store.messagesById['msg-2']).toMatchObject({
      type: 'assistant',
      content: '重试后的 API 回复',
      status: 'received',
      roleId: 'role-1',
    })
    expect(response.store.messagesById['msg-1']).toMatchObject({
      status: 'received',
      deliveryStatus: { 'role-1': 'received' },
    })
  })

  it('stops an active external model stream without requiring an iframe', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.rolesById['role-1'].modelSource = 'external'
    startingStore.rolesById['role-1'].externalModelId = 'model-1'
    startingStore.rolesById['role-1'].status = 'thinking'
    startingStore.rolesById['role-1'].lastPromptMessageId = 'msg-1'
    startingStore.rolesById['role-1'].replyAttemptId = 'attempt-1'
    startingStore.messagesById['msg-1'] = {
      id: 'msg-1',
      chatId: 'chat-1',
      seq: 1,
      type: 'user',
      content: '请回答',
      targetRoleIds: ['role-1'],
      createdAt: 1,
      status: 'pending',
      deliveryStatus: { 'role-1': 'pending' },
    }
    startingStore.chatsById['chat-1'].messageIds = ['msg-1']
    startingStore.chatsById['chat-1'].nextMessageSeq = 2

    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const abort = vi.fn()
    const getByRole = vi.fn(() => undefined)
    const sendRoleMessage = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      externalModelClient: { complete: vi.fn() },
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-stopped`),
      now: vi.fn(() => 200),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole,
      },
      sendRoleMessage,
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
      externalModelRuns: {
        abort,
        register: vi.fn(),
        unregister: vi.fn(),
      },
    } as never)

    const stopRoute = routes.find(route => route.type === 'GROUP_ROLE_STOP_REPLY')
    const response = await stopRoute?.handler({ type: 'GROUP_ROLE_STOP_REPLY', chatId: 'chat-1', roleId: 'role-1' }, {})

    expect(response).toMatchObject({ ok: true, messageId: 'msg-1' })
    expect(abort).toHaveBeenCalledWith('chat-1', 'role-1', 'attempt-1')
    expect(getByRole).not.toHaveBeenCalled()
    expect(sendRoleMessage).not.toHaveBeenCalled()
    expect(currentStore.rolesById['role-1']).toMatchObject({
      status: 'stopped',
      replyAttemptId: 'stopped-stopped',
    })
  })

  it('locally stops a site reply when the role iframe receiver has disconnected', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.rolesById['role-1'].status = 'thinking'
    startingStore.rolesById['role-1'].lastPromptMessageId = 'msg-1'
    startingStore.rolesById['role-1'].replyAttemptId = 'attempt-1'
    startingStore.messagesById['msg-1'] = {
      id: 'msg-1',
      chatId: 'chat-1',
      seq: 1,
      type: 'user',
      content: '请回答',
      targetRoleIds: ['role-1'],
      createdAt: 1,
      status: 'sent',
      deliveryStatus: { 'role-1': 'sent' },
    }
    startingStore.chatsById['chat-1'].messageIds = ['msg-1']
    startingStore.chatsById['chat-1'].nextMessageSeq = 2

    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const broadcastStoreUpdated = vi.fn()
    const sendRoleMessage = vi.fn(async () => {
      throw new Error('Could not establish connection. Receiving end does not exist.')
    })
    const routes = createMessageHandlers({
      broadcastStoreUpdated,
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-stopped`),
      now: vi.fn(() => 200),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => ({ chatId: 'chat-1', roleId: 'role-1', tabId: 101, frameId: 7, ready: true, lastSeenAt: 100 })),
      },
      sendRoleMessage,
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
    })

    const stopRoute = routes.find(route => route.type === 'GROUP_ROLE_STOP_REPLY')
    const response = await stopRoute?.handler({ type: 'GROUP_ROLE_STOP_REPLY', chatId: 'chat-1', roleId: 'role-1' }, {}) as { store: OpenTeamStore }

    expect(response).toMatchObject({ ok: true, messageId: 'msg-1' })
    expect(sendRoleMessage).toHaveBeenCalledWith(101, 7, expect.objectContaining({
      type: 'TEAM_STOP_GENERATION',
      messageId: 'msg-1',
      replyAttemptId: 'attempt-1',
    }))
    expect(response.store.rolesById['role-1']).toMatchObject({
      status: 'stopped',
      replyAttemptId: 'stopped-stopped',
    })
    expect(broadcastStoreUpdated).toHaveBeenCalledWith(response.store)
  })

  it('finalizes the visible external assistant message even when abort does not reach the stream', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.rolesById['role-1'].modelSource = 'external'
    startingStore.rolesById['role-1'].externalModelId = 'model-1'
    startingStore.rolesById['role-1'].status = 'thinking'
    startingStore.rolesById['role-1'].lastPromptMessageId = 'msg-1'
    startingStore.rolesById['role-1'].replyAttemptId = 'attempt-1'
    startingStore.messagesById['msg-1'] = {
      id: 'msg-1',
      chatId: 'chat-1',
      seq: 1,
      type: 'user',
      content: '请回答',
      targetRoleIds: ['role-1'],
      createdAt: 1,
      status: 'sent',
      deliveryStatus: { 'role-1': 'sent' },
    }
    startingStore.messagesById['msg-2'] = {
      id: 'msg-2',
      chatId: 'chat-1',
      seq: 2,
      type: 'assistant',
      content: '已经收到的流式内容',
      roleId: 'role-1',
      roleName: '工程师',
      createdAt: 2,
      status: 'pending',
    }
    startingStore.chatsById['chat-1'].messageIds = ['msg-1', 'msg-2']
    startingStore.chatsById['chat-1'].nextMessageSeq = 3

    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    const abort = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      externalModelClient: { complete: vi.fn() },
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => `${prefix}-stopped`),
      now: vi.fn(() => 200),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => undefined),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
      externalModelRuns: {
        abort,
        register: vi.fn(),
        unregister: vi.fn(),
      },
    } as never)

    const stopRoute = routes.find(route => route.type === 'GROUP_ROLE_STOP_REPLY')
    const response = await stopRoute?.handler({ type: 'GROUP_ROLE_STOP_REPLY', chatId: 'chat-1', roleId: 'role-1' }, {}) as { store: OpenTeamStore }

    expect(abort).toHaveBeenCalledWith('chat-1', 'role-1', 'attempt-1')
    expect(response.store.messagesById['msg-2']).toMatchObject({
      content: '已经收到的流式内容',
      status: 'received',
    })
    expect(response.store.messagesById['msg-1']).toMatchObject({
      status: 'received',
      deliveryStatus: { 'role-1': 'received' },
    })
    expect(response.store.rolesById['role-1'].lastPromptMessageId).toBeUndefined()
    expect(response.store.rolesById['role-1'].replyAttemptId).toBeUndefined()
  })

  it('keeps a stopped external stream in its existing assistant message', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.settings.externalModelOrder = ['model-1']
    startingStore.settings.externalModelsById = {
      'model-1': {
        id: 'model-1',
        name: '流式模型',
        format: 'openai',
        baseUrl: 'https://api.example.test/v1',
        apiKey: 'sk-test',
        modelName: 'local-chat-model',
        createdAt: 1,
        updatedAt: 1,
      },
    }
    startingStore.rolesById['role-1'].modelSource = 'external'
    startingStore.rolesById['role-1'].externalModelId = 'model-1'

    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    let firstChunkConsumed!: () => void
    const firstChunkStored = new Promise<void>(resolve => {
      firstChunkConsumed = resolve
    })
    const externalModelClient = {
      stream: vi.fn(async function* () {
        yield '第一段'
        firstChunkConsumed()
        await new Promise<void>(() => undefined)
      }),
    }
    let messageIdSeq = 0
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      externalModelClient: externalModelClient as never,
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => prefix === 'msg' ? `${prefix}-${++messageIdSeq}` : `${prefix}-1`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole: vi.fn(() => undefined),
      },
      sendRoleMessage: vi.fn(),
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
    })

    const sendRoute = routes.find(route => route.type === 'GROUP_MESSAGE_SEND')
    const stopRoute = routes.find(route => route.type === 'GROUP_ROLE_STOP_REPLY')
    const sendPromise = sendRoute?.handler({ type: 'GROUP_MESSAGE_SEND', chatId: 'chat-1', raw: '@all 流式回答' }, {}) as Promise<{ store: OpenTeamStore }>
    await firstChunkStored
    const stopResponse = await stopRoute?.handler({ type: 'GROUP_ROLE_STOP_REPLY', chatId: 'chat-1', roleId: 'role-1' }, {}) as { store: OpenTeamStore }

    expect(stopResponse.store.messagesById['msg-2']).toMatchObject({
      type: 'assistant',
      content: '第一段',
      status: 'received',
      roleId: 'role-1',
    })
    expect(stopResponse.store.rolesById['role-1'].lastPromptMessageId).toBeUndefined()
    expect(stopResponse.store.rolesById['role-1'].replyAttemptId).toBeUndefined()

    const responseOrTimeout = await Promise.race([
      sendPromise,
      new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), 25)),
    ])

    expect(currentStore.chatsById['chat-1'].messageIds).toEqual(['msg-1', 'msg-2'])
    expect(responseOrTimeout).not.toBe('timeout')
    const response = responseOrTimeout as { store: OpenTeamStore }
    expect(response.store.messagesById['msg-2']).toMatchObject({
      type: 'assistant',
      content: '第一段',
      status: 'received',
      roleId: 'role-1',
    })
    expect(response.store.rolesById['role-1']).toMatchObject({ status: 'stopped' })
    expect(response.store.rolesById['role-1'].lastPromptMessageId).toBeUndefined()
    expect(response.store.rolesById['role-1'].replyAttemptId).toBeUndefined()
  })

  it('retries external model replies by discarding the selected assistant message and streaming again', async () => {
    vi.resetModules()
    const startingStore = createStoreWithReadyRole()
    startingStore.settings.externalModelOrder = ['model-1']
    startingStore.settings.externalModelsById = {
      'model-1': {
        id: 'model-1',
        name: 'OpenRouter Claude',
        format: 'openai',
        baseUrl: 'https://api.example.test/v1',
        apiKey: 'sk-test',
        modelName: 'anthropic/claude-sonnet',
        createdAt: 1,
        updatedAt: 1,
      },
    }
    startingStore.rolesById['role-1'].modelSource = 'external'
    startingStore.rolesById['role-1'].externalModelId = 'model-1'
    startingStore.messagesById['msg-user'] = {
      id: 'msg-user',
      chatId: 'chat-1',
      seq: 1,
      type: 'user',
      content: '重新回答这个问题',
      targetRoleIds: ['role-1'],
      createdAt: 1,
      status: 'received',
      deliveryStatus: { 'role-1': 'received' },
    }
    startingStore.messagesById['msg-old-reply'] = {
      id: 'msg-old-reply',
      chatId: 'chat-1',
      seq: 2,
      type: 'assistant',
      content: '旧 API 回复',
      roleId: 'role-1',
      roleName: '工程师',
      createdAt: 2,
      status: 'received',
    }
    startingStore.chatsById['chat-1'].messageIds = ['msg-user', 'msg-old-reply']
    startingStore.chatsById['chat-1'].nextMessageSeq = 3

    let currentStore = structuredClone(startingStore)
    vi.doMock('./storeAccess', async importOriginal => {
      const actual = await importOriginal<typeof import('./storeAccess')>()
      return {
        ...actual,
        mutateStore: vi.fn(async (mutator: (store: OpenTeamStore) => unknown) => {
          const result = await mutator(currentStore)
          currentStore = structuredClone(currentStore)
          return { store: currentStore, result }
        }),
      }
    })

    const { createMessageHandlers } = await import('./messageHandlers')
    let messageIdSeq = 0
    const externalModelClient = {
      stream: vi.fn(async function* () {
        yield '新的 API 回复'
      }),
      complete: vi.fn(),
    }
    const getByRole = vi.fn(() => undefined)
    const sendRoleMessage = vi.fn()
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(),
      externalModelClient,
      getChatStatusFromRoles: () => 'ready',
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: vi.fn((prefix: string) => prefix === 'msg' ? `${prefix}-new-${++messageIdSeq}` : `${prefix}-retry`),
      now: vi.fn(() => 100),
      runtimeFrames: {
        bind: vi.fn(),
        getByAddress: vi.fn(),
        getByRole,
      },
      sendRoleMessage,
      sendError: vi.fn(),
      sendPrompt: vi.fn(),
    })

    const retryRoute = routes.find(route => route.type === 'GROUP_ROLE_RETRY_REPLY')
    const response = await retryRoute?.handler({ type: 'GROUP_ROLE_RETRY_REPLY', chatId: 'chat-1', roleId: 'role-1', messageId: 'msg-old-reply' }, {}) as { ok: boolean; store: OpenTeamStore }

    expect(response.ok).toBe(true)
    expect(response.store.messagesById['msg-old-reply']).toBeUndefined()
    expect(response.store.chatsById['chat-1'].messageIds).toEqual(['msg-user', 'msg-new-1'])
    expect(response.store.messagesById['msg-new-1']).toMatchObject({
      type: 'assistant',
      roleId: 'role-1',
      content: '新的 API 回复',
      status: 'received',
    })
    expect(response.store.messagesById['msg-user']).toMatchObject({
      status: 'received',
      deliveryStatus: { 'role-1': 'received' },
    })
    expect(externalModelClient.stream).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.stringContaining('重新回答这个问题'),
    }))
    expect(getByRole).not.toHaveBeenCalled()
    expect(sendRoleMessage).not.toHaveBeenCalled()
  })
})
