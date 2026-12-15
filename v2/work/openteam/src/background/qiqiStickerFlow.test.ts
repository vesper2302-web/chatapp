import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatContextMessage } from '../group/contextSync'
import { createDefaultStore } from '../group/store'
import type { GroupChat, GroupRole, RuntimeFrameBinding } from '../group/types'
import type { ImageAttachmentBlobRecord } from '../shared/imageAttachmentRepository'
import { resetQiqiStickerInstructions } from '../shared/qiqiStickers'
import { acknowledgeStickerInstructions, prepareRolePromptDelivery, rememberStickerInstructionConversation } from './rolePromptDelivery'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.doUnmock('./storeAccess')
})

describe('星语琪琪表情包', () => {
  it('stores a real local image, deduplicates replies, and relays only a caption', async () => {
    const store = createDefaultStore()
    const chat: GroupChat = {
      id: 'room', name: '星语', mode: 'independent', roleIds: ['qiqi', 'nana'], messageIds: ['user'],
      nextMessageSeq: 2, status: 'running', createdAt: 1, updatedAt: 1,
    }
    const qiqi: GroupRole = {
      id: 'qiqi', chatId: chat.id, chatSite: 'chatgpt', name: '琪琪', status: 'thinking',
      contextCursor: 0, lastPromptMessageId: 'user', replyAttemptId: 'attempt', createdAt: 1, updatedAt: 1,
    }
    const nana: GroupRole = {
      ...qiqi, id: 'nana', chatSite: 'gemini', name: '奈奈', promptMode: 'relay', lastPromptMessageId: undefined,
    }
    const user = {
      id: 'user', chatId: chat.id, seq: 1, type: 'user', content: '今天拿奖啦', createdAt: 1,
      status: 'sent', targetRoleIds: ['qiqi'], deliveryStatus: { qiqi: 'sent' },
    } as const
    const userMessage = store.messagesById.user = { ...user, targetRoleIds: ['qiqi'] }
    store.chatsById[chat.id] = chat
    store.rolesById = { qiqi, nana }
    const binding: RuntimeFrameBinding = { chatId: chat.id, roleId: 'qiqi', tabId: 101, frameId: 7, ready: true, lastSeenAt: 1 }
    vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => 'chrome-extension://local/' + path } })
    const original = await readFile('public/stickers/qiqi/heart.png')
    const fetcher = vi.fn(async () => new Response(new Uint8Array(original), { headers: { 'content-type': 'image/png' } }))
    vi.stubGlobal('fetch', fetcher)
    vi.doMock('./storeAccess', async importOriginal => ({
      ...await importOriginal<typeof import('./storeAccess')>(),
      mutateStore: vi.fn(async mutator => ({ store, result: await mutator(store) })),
    }))
    const { createMessageHandlers } = await import('./messageHandlers')
    const { createImageAttachmentService } = await import('./imageAttachments')
    const records = new Map<string, ImageAttachmentBlobRecord>()
    const images = createImageAttachmentService({
      fetchImage: fetcher,
      repository: {
        put: async record => { records.set(record.id, record) },
        get: async id => records.get(id),
        deleteByIds: async ids => { for (const id of ids) records.delete(id) },
        deleteByMessageIds: async () => {},
        deleteByChatId: async () => {},
        deleteOrphans: async () => {},
      },
      newId: () => 'attachment',
      now: () => 100,
    })
    const runtimeFrames = { bind: vi.fn(), getByAddress: vi.fn(() => binding), getByRole: vi.fn(() => binding) }
    const common = { store, chat, userMessage, roles: [qiqi, nana], messages: [userMessage], timestamp: 100, newId: () => 'attempt', runtimeFrames }
    expect(prepareRolePromptDelivery({ ...common, role: qiqi }).delivery?.message.content).toContain('[[STICKER:heart]]')
    expect(prepareRolePromptDelivery({ ...common, role: nana }).delivery?.message.content).not.toContain('[[STICKER:')
    const routes = createMessageHandlers({
      broadcastStoreUpdated: vi.fn(), getChatStatusFromRoles: () => 'ready', imageAttachments: images,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      newId: () => 'reply-sticker', now: () => 100, runtimeFrames,
      sendRoleMessage: vi.fn(), sendError: vi.fn(), sendPrompt: vi.fn(),
    })
    const route = routes.find(item => item.type === 'TEAM_ROLE_REPLY')!
    const message = {
      type: 'TEAM_ROLE_REPLY', chatId: chat.id, roleId: 'qiqi', messageId: 'user',
      replyAttemptId: 'attempt', conversationUrl: 'https://chatgpt.com/c/test', contentFormat: 'markdown', content: '恭喜！\n\n真替你开心。\n`[[STICKER:heart]]`',
    }
    const sender = { tab: { id: 101 } as chrome.tabs.Tab, frameId: 7, url: 'https://chatgpt.com/c/test' }
    await route.handler(message, sender)
    const reply = store.messagesById['reply-sticker']
    expect(reply.content).toBe('恭喜！\n\n真替你开心。')
    expect(reply.attachments).toMatchObject([{ id: 'attachment', source: 'local-sticker', alt: '心动靠近', status: 'ready' }])
    expect(Buffer.from(await records.get('attachment')!.blob.arrayBuffer())).toEqual(original)
    expect(formatContextMessage(reply)).toContain('[发来表情：心动靠近]')
    const nextUser = { ...userMessage, id: 'next', seq: 3, content: '奈奈呢' }
    const next = { ...common, userMessage: nextUser, messages: [userMessage, reply, nextUser] }
    expect(prepareRolePromptDelivery({ ...next, role: structuredClone(qiqi) }).delivery?.message.content).not.toContain('[星语表情包提示]')
    const switched: GroupRole = { ...structuredClone(qiqi), geminiConversationId: 'second-chat', replyAttemptId: undefined }
    expect(prepareRolePromptDelivery({ ...next, role: switched }).delivery?.message.content).toContain('[星语表情包提示]')
    expect(prepareRolePromptDelivery({ ...next, role: switched }).delivery?.message.content).toContain('[星语表情包提示]')
    acknowledgeStickerInstructions(switched, 'attempt')
    expect(prepareRolePromptDelivery({ ...next, role: switched }).delivery?.message.content).not.toContain('[星语表情包提示]')
    const legacy = { ...qiqi, qiqiStickerInstructions: undefined }
    expect(prepareRolePromptDelivery({ ...next, role: legacy }).delivery?.message.content).not.toContain('[星语表情包提示]')
    resetQiqiStickerInstructions(switched)
    delete switched.geminiConversationId
    expect(prepareRolePromptDelivery({ ...next, role: switched }).delivery?.message.content).toContain('[星语表情包提示]')
    acknowledgeStickerInstructions(switched, 'attempt')
    expect(prepareRolePromptDelivery({ ...next, role: switched }).delivery?.message.content).not.toContain('[星语表情包提示]')
    switched.geminiConversationId = 'third-chat'
    rememberStickerInstructionConversation(switched)
    expect(prepareRolePromptDelivery({ ...next, role: switched }).delivery?.message.content).not.toContain('[星语表情包提示]')
    const relay = prepareRolePromptDelivery({ ...common, userMessage: nextUser, messages: [userMessage, reply, nextUser], role: nana })
    expect(relay.delivery?.message.content).toContain('[发来表情：心动靠近]')
    expect(relay.delivery?.attachmentRefs).toBeUndefined()
    expect(await route.handler(message, sender)).toMatchObject({ ignored: true })
    const resync = routes.find(item => item.type === 'TEAM_ROLE_REPLY_RESYNC')!
    await resync.handler({ ...message, type: 'TEAM_ROLE_REPLY_RESYNC', messageId: reply.id, content: '[[STICKER:heart]]' }, sender)
    expect(reply.content).toBe('')
    expect(reply.attachments).toMatchObject([{ id: 'attachment', source: 'local-sticker' }])
    expect(formatContextMessage(reply)).toContain('[发来表情：心动靠近]')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(records.size).toBe(1)
  })
})
