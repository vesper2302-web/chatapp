import { describe, expect, it, vi } from 'vitest'
import { createDefaultStore } from '../group/store'
import type { GroupMessage, GroupRole, OpenTeamStore } from '../group/types'
import { createControlActionExecutor, readTaskResult } from './controlHandlers'
import type { RuntimeMessage } from './runtimeClient'

describe('background control handlers', () => {
  it('renames a chat through the existing update route and rejects blank names', async () => {
    const store = createDefaultStore()
    const routeRuntimeMessage = vi.fn(async (_message: RuntimeMessage) => ({ ok: true, chat: { id: 'c', name: '龙猫和她们的人类' } }))
    const execute = createControlActionExecutor({
      loadStore: async () => store, routeRuntimeMessage,
      runtimeFrames: { list: () => [] }, syncTabBridge: vi.fn(), waitFor: vi.fn(), now: Date.now,
    })
    expect(await execute({ id: 'blank', action: 'chat.update', payload: { chatId: 'c', name: '  ' } }))
      .toMatchObject({ ok: false, error: { code: 'invalid_request' } })
    expect(await execute({ id: 'name', action: 'chat.update', payload: { chatId: 'c', name: ' 龙猫和她们的人类 ' } }))
      .toMatchObject({ ok: true, data: { id: 'c', name: '龙猫和她们的人类' } })
    expect(routeRuntimeMessage.mock.calls).toEqual([[{ type: 'GROUP_CHAT_UPDATE', chatId: 'c', patch: { name: '龙猫和她们的人类' } }]])
  })

  it('routes reply recovery with scoped IDs and does not treat an invalid message ID as a generic retry', async () => {
    const store = createDefaultStore()
    const routeRuntimeMessage = vi.fn(async (message: RuntimeMessage) => message.type === 'GROUP_MESSAGE_RESYNC_REPLY'
      ? { ok: true, message: { id: 'failed', status: 'received' } }
      : { ok: true, messageId: 'original' })
    const execute = createControlActionExecutor({
      loadStore: async () => store, routeRuntimeMessage,
      runtimeFrames: { list: () => [] }, syncTabBridge: vi.fn(), waitFor: vi.fn(), now: Date.now,
    })
    const payload = { chatId: 'c', roleId: 'r' }
    expect(await execute({ id: 'missing', action: 'message.resync', payload }))
      .toMatchObject({ ok: false, error: { code: 'invalid_request' } })
    expect(await execute({ id: 'invalid', action: 'role.retry', payload: { ...payload, messageId: null } }))
      .toMatchObject({ ok: false, error: { code: 'invalid_request' } })
    expect(await execute({ id: 'pull', action: 'message.resync', payload: { ...payload, messageId: 'failed' } }))
      .toMatchObject({ ok: true, data: { message: { id: 'failed', status: 'received' } } })
    expect(await execute({ id: 'retry', action: 'role.retry', payload: { ...payload, messageId: 'failed' } }))
      .toMatchObject({ ok: true, data: { messageId: 'original' } })
    expect(await execute({ id: 'latest', action: 'role.retry', payload }))
      .toMatchObject({ ok: true, data: { messageId: 'original' } })
    expect(routeRuntimeMessage.mock.calls).toEqual([
      [{ ...payload, type: 'GROUP_MESSAGE_RESYNC_REPLY', messageId: 'failed' }],
      [{ ...payload, type: 'GROUP_ROLE_RETRY_REPLY', messageId: 'failed' }],
      [{ ...payload, type: 'GROUP_ROLE_RETRY_REPLY' }],
    ])
  })

  it('defaults clear to history only and routes explicit page and role resets', async () => {
    const store = createDefaultStore()
    const routeRuntimeMessage = vi.fn(async () => ({ ok: true, role: { id: 'r' } }))
    const execute = createControlActionExecutor({
      loadStore: async () => store, routeRuntimeMessage,
      runtimeFrames: { list: () => [] }, syncTabBridge: vi.fn(), waitFor: vi.fn(), now: Date.now,
    })
    const chatId = 'c'
    expect(await execute({ id: 'legacy', action: 'chat.clear', payload: { chatId } })).toMatchObject({ ok: true })
    expect(await execute({ id: 'reset', action: 'chat.clear', payload: { chatId, resetPages: true } })).toMatchObject({ ok: true })
    expect(await execute({ id: 'role', action: 'role.newChat', payload: { chatId, roleId: 'r' } })).toMatchObject({ ok: true, data: { role: { id: 'r' } } })
    expect(routeRuntimeMessage.mock.calls).toEqual([
      [{ type: 'GROUP_CHAT_CLEAR_MESSAGES', chatId, resetPages: false }],
      [{ type: 'GROUP_CHAT_CLEAR_MESSAGES', chatId, resetPages: true }],
      [{ type: 'GROUP_ROLE_NEW_CHAT', chatId, roleId: 'r' }],
    ])
  })

  it('gets an attachment only through its owning chat and message', async () => {
    const store = createDefaultStore()
    store.chatsById['chat-1'] = { id: 'chat-1', name: '1', mode: 'independent', roleIds: [], messageIds: ['message'], nextMessageSeq: 2, status: 'ready', createdAt: 1, updatedAt: 1 }
    store.chatsById['chat-2'] = { ...store.chatsById['chat-1'], id: 'chat-2' }
    store.messagesById.message = {
      ...makeReply('message', 'r', 'AI', '', 1, 'prompt'),
      attachments: [{ id: 'photo', type: 'image', status: 'ready' }],
    }
    const record = { id: 'photo', chatId: 'chat-1', messageId: 'message', blob: new Blob(['abc']), mimeType: 'image/png', size: 3, fileName: 'photo.png', createdAt: 1 }
    const get = vi.fn(async () => record)
    const execute = createControlActionExecutor({
      loadStore: async () => store, imageAttachmentRepository: { get }, routeRuntimeMessage: vi.fn(),
      runtimeFrames: { list: () => [] }, syncTabBridge: vi.fn(), waitFor: vi.fn(), now: Date.now,
    })
    const read = (chatId: string, range = {}) => execute({ id: 'download', action: 'attachment.get', payload: { chatId, attachmentId: 'photo', ...range } })
    expect(await read('chat-2')).toMatchObject({ ok: false, error: { code: 'attachment_not_found' } })
    expect(get).not.toHaveBeenCalled()
    expect(await read('chat-1')).toMatchObject({ ok: true, data: { id: 'photo', dataBase64: 'YWJj', fileName: 'photo.png', mimeType: 'image/png', size: 3 } })
    expect(await read('chat-1', { offset: 1, length: 2 })).toMatchObject({ ok: true, data: { dataBase64: 'YmM=', size: 3 } })
    record.messageId = 'unrelated'
    expect(await read('chat-1')).toMatchObject({ ok: false, error: { code: 'attachment_not_found' } })
  })

  it('routes create-and-post through existing chat, role, and message runtime commands', async () => {
    const store = createDefaultStore()
    store.settings.agentControlEnabled = true
    const routeRuntimeMessage = vi.fn(async (message: RuntimeMessage) => {
      if (message.type === 'GROUP_CHAT_CREATE') {
        const chat = {
          id: 'chat-1',
          name: String(message.name),
          mode: 'independent',
          roleIds: [],
          messageIds: [],
          nextMessageSeq: 1,
          status: 'draft',
          createdAt: 1,
          updatedAt: 1,
        } satisfies OpenTeamStore['chatsById'][string]
        store.chatsById[chat.id] = chat
        store.chatOrder = [chat.id]
        store.currentChatId = chat.id
        return { ok: true, chat, store }
      }
      if (message.type === 'GROUP_ROLES_CREATE_BATCH') {
        const roles: GroupRole[] = [
          makeRole('chat-1', 'role-eng', '工程师'),
          makeRole('chat-1', 'role-pm', '产品经理'),
        ]
        store.chatsById['chat-1'].roleIds = roles.map(role => role.id)
        store.rolesById = Object.fromEntries(roles.map(role => [role.id, role]))
        return { ok: true, roles, store }
      }
      if (message.type === 'GROUP_CHAT_SWITCH') {
        store.currentChatId = String(message.chatId)
        return { ok: true, store }
      }
      if (message.type === 'GROUP_MESSAGE_SEND') {
        const userMessage: GroupMessage = {
          id: 'msg-task',
          chatId: 'chat-1',
          seq: 1,
          type: 'user',
          content: '请评估这个方案',
          targetRoleIds: ['role-eng', 'role-pm'],
          mentionsAll: true,
          createdAt: 2,
          status: 'pending',
          deliveryStatus: { 'role-eng': 'pending', 'role-pm': 'pending' },
        }
        store.messagesById[userMessage.id] = userMessage
        store.chatsById['chat-1'].messageIds = [userMessage.id]
        return { ok: true, message: userMessage, store }
      }
      throw new Error(`unexpected route ${message.type}`)
    })
    const executor = createControlActionExecutor({
      loadStore: async () => store,
      routeRuntimeMessage,
      runtimeFrames: { list: () => [] },
      syncTabBridge: vi.fn(),
      waitFor: async () => undefined,
      now: () => 10,
    })

    const result = await executor({
      id: 'cmd-1',
      action: 'run.createAndPost',
      payload: {
        chat: { name: '方案评审', mode: 'independent' },
        roles: [
          { source: 'temporary', name: '工程师', systemPrompt: '从工程角度评估' },
          { source: 'temporary', name: '产品经理', systemPrompt: '从产品角度评估' },
        ],
        task: { target: 'all', content: '请评估这个方案' },
        options: { waitForReplies: false },
      },
    })

    expect(result.ok).toBe(true)
    expect(result.data).toMatchObject({
      chat: { id: 'chat-1', name: '方案评审' },
      roles: [{ id: 'role-eng' }, { id: 'role-pm' }],
      taskMessage: { id: 'msg-task', status: 'pending' },
    })
    expect(routeRuntimeMessage).toHaveBeenNthCalledWith(1, expect.objectContaining({
      type: 'GROUP_CHAT_CREATE',
      name: '方案评审',
      mode: 'independent',
    }))
    expect(routeRuntimeMessage).toHaveBeenNthCalledWith(2, expect.objectContaining({
      type: 'GROUP_ROLES_CREATE_BATCH',
      chatId: 'chat-1',
      items: expect.arrayContaining([
        expect.objectContaining({ source: 'temporary', name: '工程师', systemPrompt: '从工程角度评估' }),
      ]),
    }))
    expect(routeRuntimeMessage).toHaveBeenNthCalledWith(3, expect.objectContaining({
      type: 'GROUP_CHAT_SWITCH',
      chatId: 'chat-1',
    }))
    expect(routeRuntimeMessage).toHaveBeenNthCalledWith(4, expect.objectContaining({
      type: 'GROUP_MESSAGE_SEND',
      chatId: 'chat-1',
      raw: '@所有人 请评估这个方案',
    }))
  })

  it('reads replies belonging to a task message without leaking later turns', () => {
    const store = createDefaultStore()
    store.chatsById['chat-1'] = {
      id: 'chat-1',
      name: '评审群',
      mode: 'independent',
      roleIds: ['role-eng', 'role-pm'],
      messageIds: ['msg-task', 'msg-eng', 'msg-pm', 'msg-next', 'msg-later'],
      nextMessageSeq: 6,
      status: 'ready',
      createdAt: 1,
      updatedAt: 5,
    }
    store.rolesById['role-eng'] = makeRole('chat-1', 'role-eng', '工程师')
    store.rolesById['role-pm'] = makeRole('chat-1', 'role-pm', '产品经理')
    store.messagesById['msg-task'] = {
      id: 'msg-task',
      chatId: 'chat-1',
      seq: 1,
      type: 'user',
      content: '请评估这个方案',
      targetRoleIds: ['role-eng', 'role-pm'],
      createdAt: 1,
      status: 'received',
      deliveryStatus: { 'role-eng': 'received', 'role-pm': 'received' },
    }
    store.messagesById['msg-eng'] = makeReply('msg-eng', 'role-eng', '工程师', '工程可行', 2, 'msg-task')
    store.messagesById['msg-pm'] = makeReply('msg-pm', 'role-pm', '产品经理', '产品可行', 3, 'msg-task')
    store.messagesById['msg-next'] = {
      id: 'msg-next',
      chatId: 'chat-1',
      seq: 4,
      type: 'user',
      content: '继续追问',
      targetRoleIds: ['role-eng'],
      createdAt: 4,
      status: 'pending',
    }
    store.messagesById['msg-later'] = makeReply('msg-later', 'role-eng', '工程师', '后续回复', 5, 'msg-next')

    expect(readTaskResult(store, 'chat-1', 'msg-task')).toMatchObject({
      messageId: 'msg-task',
      status: 'received',
      replies: [
        { messageId: 'msg-eng', roleId: 'role-eng', content: '工程可行' },
        { messageId: 'msg-pm', roleId: 'role-pm', content: '产品可行' },
      ],
    })
  })
})

function makeRole(chatId: string, id: string, name: string): GroupRole {
  return {
    id,
    chatId,
    name,
    systemPrompt: `${name}人设`,
    status: 'ready',
    contextCursor: 0,
    createdAt: 1,
    updatedAt: 1,
  }
}

function makeReply(id: string, roleId: string, roleName: string, content: string, seq: number, sourceMessageId: string): GroupMessage {
  return {
    id,
    chatId: 'chat-1',
    seq,
    type: 'assistant',
    content,
    roleId,
    roleName,
    sourceMessageId,
    createdAt: seq,
    status: 'received',
  }
}
