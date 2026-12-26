import { afterEach, expect, it, vi } from 'vitest'
import { createDefaultStore, loadStore, STORE_KEY } from '../group/store'
import type { GroupRole } from '../group/types'
import type { ImageAttachmentBlobRecord } from '../shared/imageAttachmentRepository'
import { createControlActionExecutor } from './controlHandlers'
import { createImageAttachmentService } from './imageAttachments'
import { createMessageHandlers } from './messageHandlers'
import { createMessageRouter } from './messageRouter'
import { createRuntimeFrameRegistry } from './runtimeFrames'

afterEach(() => { vi.unstubAllGlobals() })

it('persists a pure image turn and sends the same image to both relay roles', async () => {
  const store = createDefaultStore()
  const chatId = 'chat'
  const roleIds = ['gpt', 'gemini']
  store.chatsById[chatId] = { id: chatId, name: 'Group', roleIds, mode: 'independent', messageIds: [], nextMessageSeq: 1, status: 'ready', createdAt: 1, updatedAt: 1 }
  store.chatOrder = [chatId]
  const frames = createRuntimeFrameRegistry()
  for (const [index, id] of roleIds.entries()) {
    store.rolesById[id] = {
      id, chatId, name: index === 0 ? '琪琪' : '奈奈', chatSite: index === 0 ? 'chatgpt' : 'gemini', promptMode: 'relay',
      status: 'ready', contextCursor: 0, systemPrompt: '', createdAt: 1, updatedAt: 1,
    } satisfies GroupRole
    frames.bind({ chatId, roleId: id, tabId: index + 101, frameId: 0, documentId: id, ready: true, lastSeenAt: 1 })
  }
  const storage: Record<string, unknown> = { [STORE_KEY]: store }
  vi.stubGlobal('chrome', { storage: { local: {
    get: async (key?: string | string[]) => structuredClone(key === undefined ? storage : Object.fromEntries([key].flat().map(id => [id, storage[id]]))),
    set: async (items: Record<string, unknown>) => { Object.assign(storage, structuredClone(items)) },
    remove: async (keys: string | string[]) => { for (const key of [keys].flat()) delete storage[key] },
  } } })
  const blobs = new Map<string, ImageAttachmentBlobRecord>()
  const repository = {
    put: vi.fn(async (record: ImageAttachmentBlobRecord) => { blobs.set(record.id, record) }),
    get: async (id: string) => blobs.get(id),
    deleteByIds: async (ids: string[]) => { for (const id of ids) blobs.delete(id) },
    deleteByMessageIds: vi.fn(), deleteByChatId: vi.fn(), deleteOrphans: vi.fn(),
  }
  let sequence = 0
  const newId = (prefix: string) => `${prefix}-${++sequence}`
  const fetchImage = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/webp' } }))
  const imageAttachments = createImageAttachmentService({ repository, fetchImage, newId: () => newId('image'), now: Date.now })
  const sendPrompt = vi.fn()
  const route = createMessageRouter(createMessageHandlers({
    runtimeFrames: frames, imageAttachments, sendPrompt, now: Date.now, newId,
    broadcastStoreUpdated: vi.fn(), getChatStatusFromRoles: () => 'ready',
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() }, sendError: vi.fn(), sendRoleMessage: vi.fn(),
  }))
  const execute = createControlActionExecutor({
    loadStore, imageAttachmentRepository: repository, routeRuntimeMessage: async message => route(message, {}),
    runtimeFrames: frames, syncTabBridge: vi.fn(), waitFor: vi.fn(), now: Date.now,
  })

  const image = { name: 'screenshot.png', mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' }
  const payload = { chatId, clientMessageId: 'client', content: '', targetRoleIds: roleIds, mode: 'sequential', publishBeforeRelay: true, images: [image] }
  const post = (posted = payload) => execute({ id: 'post', action: 'task.post', payload: posted })
  const result = await post()
  expect(result).toMatchObject({ ok: true, data: { message: {
    content: '', attachments: [{ status: 'ready', type: 'image', fileName: 'screenshot.png' }],
  } } })
  const message = (result.data as { message: { id: string; attachments: { id: string }[] } }).message
  expect((await loadStore()).messagesById[message.id].clientRequest).not.toContain(image.dataBase64)
  expect((await post()).data).toMatchObject({ message: { id: message.id } })
  expect(repository.put).toHaveBeenCalledTimes(1)
  expect(await post({ ...payload, images: [{ ...image, dataBase64: 'AQID' }] })).toMatchObject({ ok: false, error: { code: 'idempotency_conflict' } })
  expect(await post({ ...payload, clientMessageId: 'invalid', images: [image, image, image, image, image] })).toMatchObject({ ok: false, error: { code: 'invalid_images' } })

  await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(1))
  expect(sendPrompt.mock.calls[0][0]).toMatchObject({ tabId: 101, message: { content: '', images: [image] } })
  await route({ ...sendPrompt.mock.calls[0][0].message, type: 'TEAM_REPLY_RECEIVED', content: '这是一张截图' }, {
    tab: { id: 101 } as chrome.tabs.Tab, frameId: 0, documentId: 'gpt', url: 'https://chatgpt.com/c/1',
  })
  await execute({ id: 'advance', action: 'task.advance', payload: { chatId, messageId: message.id, count: 2 } })
  await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(2))
  expect(sendPrompt.mock.calls[1][0]).toMatchObject({ tabId: 102, message: { content: '琪琪：这是一张截图', images: [image] } })
  const reply = await route({ ...sendPrompt.mock.calls[1][0].message, type: 'TEAM_REPLY_RECEIVED', content: '', images: [
    { sourceUrl: 'https://lh3.googleusercontent.com/generated-image=s2048' },
  ] }, { tab: { id: 102 } as chrome.tabs.Tab, frameId: 0, documentId: 'gemini', url: 'https://gemini.google.com/app/1' }) as { message: { attachments: { id: string }[] } }
  for (const [attachmentId, dataBase64] of [[message.attachments[0].id, image.dataBase64], [reply.message.attachments[0].id, 'AQID']]) {
    expect(await execute({ id: 'download', action: 'attachment.get', payload: { chatId, attachmentId } })).toMatchObject({ ok: true, data: { dataBase64 } })
  }
})
