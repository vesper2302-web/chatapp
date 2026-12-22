// @vitest-environment jsdom

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultStore, loadStore, STORE_KEY } from '../group/store'
import type { GroupRole } from '../group/types'
import type { ImageAttachmentBlobRecord } from '../shared/imageAttachmentRepository'
import { createControlActionExecutor } from './controlHandlers'
import { createImageAttachmentService } from './imageAttachments'
import { createMessageHandlers } from './messageHandlers'
import { createMessageRouter } from './messageRouter'
import { createRuntimeFrameRegistry } from './runtimeFrames'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Nainai animated stickers end-to-end integration', () => {
  it('stores real animated APNG bytes, deduplicates resync, relays only text to Qiqi, and renders split sticker bubbles in mobile-web', async () => {
    const store = createDefaultStore()
    const chatId = 'chat-starlit'
    store.chatsById[chatId] = {
      id: chatId,
      name: '星语三人群聊',
      roleIds: ['gem', 'gpt'],
      mode: 'collaborative',
      messageIds: [],
      nextMessageSeq: 1,
      status: 'ready',
      createdAt: 1,
      updatedAt: 1,
    }
    store.chatOrder = [chatId]
    store.currentChatId = chatId

    const frames = createRuntimeFrameRegistry()
    const roles: GroupRole[] = [
      {
        id: 'gem',
        chatId,
        name: '奈奈',
        chatSite: 'gemini',
        promptMode: 'relay',
        status: 'ready',
        contextCursor: 0,
        systemPrompt: '',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'gpt',
        chatId,
        name: '琪琪',
        chatSite: 'chatgpt',
        promptMode: 'relay',
        status: 'ready',
        contextCursor: 0,
        systemPrompt: '',
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    for (const [index, role] of roles.entries()) {
      store.rolesById[role.id] = role
      frames.bind({
        chatId,
        roleId: role.id,
        tabId: 201 + index,
        frameId: 0,
        documentId: `doc-${role.id}`,
        ready: true,
        lastSeenAt: 1,
      })
    }

    const storage: Record<string, unknown> = { [STORE_KEY]: store }
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: (assetPath: string) => `chrome-extension://openteam-test/${assetPath}`,
      },
      storage: {
        local: {
          get: async (key?: string | string[]) =>
            structuredClone(
              key === undefined
                ? storage
                : Object.fromEntries([key].flat().map(id => [id, storage[id]])),
            ),
          set: async (items: Record<string, unknown>) => {
            Object.assign(storage, structuredClone(items))
          },
          remove: async (keys: string | string[]) => {
            for (const key of [keys].flat()) delete storage[key]
          },
        },
      },
    })

    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('chrome-extension://openteam-test/')) {
        const rel = url.replace('chrome-extension://openteam-test/', '')
        const bytes = await readFile(resolve(process.cwd(), 'public', rel))
        return new Response(bytes, {
          status: 200,
          headers: { 'content-type': rel.endsWith('.png') ? 'image/png' : 'image/jpeg' },
        })
      }
      return realFetch(input, init)
    })

    const blobs = new Map<string, ImageAttachmentBlobRecord>()
    const repository = {
      put: vi.fn(async (record: ImageAttachmentBlobRecord) => {
        blobs.set(record.id, record)
      }),
      get: async (id: string) => blobs.get(id),
      deleteByIds: async (ids: string[]) => {
        for (const id of ids) blobs.delete(id)
      },
      deleteByMessageIds: vi.fn(),
      deleteByChatId: vi.fn(),
      deleteOrphans: vi.fn(),
    }

    let seq = 0
    const newId = (prefix: string) => `${prefix}-${++seq}`
    const imageAttachments = createImageAttachmentService({
      repository,
      fetchImage: vi.fn(),
      newId: () => newId('att'),
      now: Date.now,
    })
    const sendPrompt = vi.fn()
    const route = createMessageRouter(
      createMessageHandlers({
        runtimeFrames: frames,
        imageAttachments,
        sendPrompt,
        now: Date.now,
        newId,
        broadcastStoreUpdated: vi.fn(),
        getChatStatusFromRoles: () => 'ready',
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
        sendError: vi.fn(),
        sendRoleMessage: vi.fn(),
      }),
    )
    const execute = createControlActionExecutor({
      loadStore,
      imageAttachmentRepository: repository,
      routeRuntimeMessage: async message => route(message, {}),
      runtimeFrames: frames,
      syncTabBridge: vi.fn(),
      waitFor: vi.fn(),
      now: Date.now,
    })

    // Turn 1: User talks to Nainai -> Qiqi sequentially
    await execute({
      id: 'post-1',
      action: 'task.post',
      payload: {
        chatId,
        clientMessageId: 'turn-1',
        content: '今天加班好累呀，奈奈快安慰我一下',
        targetRoleIds: ['gem', 'gpt'],
        mode: 'sequential',
        publishBeforeRelay: true,
      },
    })

    await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(1))
    const firstNainaiPrompt = sendPrompt.mock.calls[0][0].message
    expect(firstNainaiPrompt.content).toContain('[星语专属动态表情包]')

    // Nainai replies with 2 paragraphs + Chinese emotion tag [[表情：贴贴♡]]
    const rawNainaiReply = '今天也太辛苦啦～快坐下歇一会儿！\n\n过来把尾巴借你靠着蹭蹭～\n[[表情：贴贴♡]]'
    const nainaiSender = {
      tab: { id: 201 } as chrome.tabs.Tab,
      frameId: 0,
      documentId: 'doc-gem',
      url: 'https://gemini.google.com/app/nainai-conv-1',
    }
    await route({ ...firstNainaiPrompt, type: 'TEAM_SEND_ACK' }, nainaiSender)
    const replyRes = (await route(
      {
        ...firstNainaiPrompt,
        type: 'TEAM_REPLY_RECEIVED',
        content: rawNainaiReply,
        conversationUrl: 'https://gemini.google.com/app/nainai-conv-1',
      },
      nainaiSender,
    )) as { message: { id: string; content: string; attachments?: Array<{ id: string; source?: string; alt?: string; mimeType?: string }> } }

    expect(replyRes.message.content).toBe('今天也太辛苦啦～快坐下歇一会儿！\n\n过来把尾巴借你靠着蹭蹭～')
    expect(replyRes.message.content).not.toContain('[[表情')
    expect(replyRes.message.attachments).toHaveLength(1)
    const stickerAtt = replyRes.message.attachments![0]
    expect(stickerAtt).toMatchObject({
      source: 'local-sticker',
      alt: '抱尾巴幸福贴贴',
      mimeType: 'image/png',
    })
    expect(repository.put).toHaveBeenCalledTimes(1)

    // Verify stored bytes are genuine animated APNG (PNG signature + acTL chunk) matching disk file byte-for-byte
    const expectedApng = await readFile(resolve(process.cwd(), 'public/stickers/nainai/snuggle.png'))
    const storedBlob = blobs.get(stickerAtt.id)!.blob
    const storedBytes = Buffer.from(await storedBlob.arrayBuffer())
    expect(storedBytes.equals(expectedApng)).toBe(true)
    expect(storedBytes.includes(Buffer.from('acTL', 'ascii'))).toBe(true)

    // Resync with raw DOM text (still containing [[表情：贴贴♡]]) must reuse attachment ID & NOT store duplicate
    const resyncRes = (await route(
      {
        type: 'TEAM_ROLE_REPLY_RESYNC',
        chatId,
        roleId: 'gem',
        messageId: replyRes.message.id,
        content: rawNainaiReply,
        conversationUrl: 'https://gemini.google.com/app/nainai-conv-1',
      },
      nainaiSender,
    )) as { message: { content: string; attachments?: Array<{ id: string }> } }
    expect(resyncRes.message.content).toBe('今天也太辛苦啦～快坐下歇一会儿！\n\n过来把尾巴借你靠着蹭蹭～')
    expect(resyncRes.message.attachments).toHaveLength(1)
    expect(resyncRes.message.attachments![0].id).toBe(stickerAtt.id)
    expect(repository.put).toHaveBeenCalledTimes(1)

    // Advance sequential relay to Qiqi: Qiqi gets text description of Nainai's sticker, ZERO image upload!
    const userMsgId = firstNainaiPrompt.messageId
    await execute({ id: 'adv-1', action: 'task.advance', payload: { chatId, messageId: userMsgId, count: 2 } })
    await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(2))
    const qiqiDelivery = sendPrompt.mock.calls[1][0]
    expect(qiqiDelivery.message.images).toBeUndefined()
    expect(qiqiDelivery.message.content).toContain('奈奈：今天也太辛苦啦～快坐下歇一会儿！\n\n过来把尾巴借你靠着蹭蹭～\n[发来表情：抱尾巴幸福贴贴]')

    await route(
      {
        ...qiqiDelivery.message,
        type: 'TEAM_REPLY_RECEIVED',
        content: '被奈奈抢先贴贴了呢。\n[[STICKER:pout]]',
        conversationUrl: 'https://chatgpt.com/c/qiqi-conv-1',
      },
      { tab: { id: 202 } as chrome.tabs.Tab, frameId: 0, documentId: 'doc-gpt', url: 'https://chatgpt.com/c/qiqi-conv-1' },
    )

    // Turn 2 to Nainai: conversationId already confirmed -> ZERO sticker tail instructions! Plus receives Qiqi's sticker text note!
    await execute({
      id: 'post-2',
      action: 'task.post',
      payload: {
        chatId,
        clientMessageId: 'turn-2',
        content: '哈哈琪琪吃醋啦',
        targetRoleIds: ['gem'],
        mode: 'parallel',
      },
    })
    await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(3))
    const secondNainaiDelivery = sendPrompt.mock.calls[2][0]
    expect(secondNainaiDelivery.message.images).toBeUndefined()
    expect(secondNainaiDelivery.message.content).not.toContain('[星语专属动态表情包]')
    expect(secondNainaiDelivery.message.content).toContain('琪琪：被奈奈抢先贴贴了呢。\n[发来表情：抱臂闹别扭]')

    // Verify mobile-web renders Nainai's 2 paragraphs + 1 separate transparent sticker bubble (3 bubbles total in .bubble-stack)
    const [html, appScript] = await Promise.all([
      readFile(resolve(process.cwd(), 'packages/openteamcli/mobile-web/index.html'), 'utf8'),
      readFile(resolve(process.cwd(), 'packages/openteamcli/mobile-web/app.js'), 'utf8'),
    ])
    const latestStore = await loadStore()
    const savedNainaiMsg = latestStore.messagesById[replyRes.message.id]
    document.documentElement.innerHTML = html
    const memStorage = new Map<string, string>()
    const mockStorage = {
      getItem: (key: string) => memStorage.get(key) ?? null,
      setItem: (key: string, val: string) => { memStorage.set(key, String(val)) },
      removeItem: (key: string) => { memStorage.delete(key) },
      clear: () => { memStorage.clear() },
    }
    vi.stubGlobal('localStorage', mockStorage)
    Object.defineProperty(window, 'localStorage', { value: mockStorage, configurable: true })
    window.history.replaceState(null, '', '/#token=test-token')
    vi.stubGlobal('WebSocket', class { close() {} send() {} })
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
    HTMLDialogElement.prototype.close ??= function () { this.open = false }
    URL.createObjectURL = () => 'blob:nainai-apng'
    URL.revokeObjectURL = () => {}
    vi.stubGlobal('fetch', (async (url: string) => {
      const { pathname } = new URL(url, window.location.origin)
      if (pathname === '/v1/status') return Response.json({ daemonConnected: true, extensionConnected: true, browserReady: true })
      if (pathname === '/v1/chats') return Response.json({ chats: [{ id: chatId, name: '星语三人群聊' }] })
      if (pathname === `/v1/chats/${chatId}`) {
        return Response.json({
          id: chatId,
          name: '星语三人群聊',
          roles: [{ id: 'gem', name: '奈奈', site: 'gemini', state: 'ready' }],
          lastSeq: savedNainaiMsg.seq,
          eventCursor: 1,
        })
      }
      if (pathname === `/v1/chats/${chatId}/messages`) {
        return Response.json({ messages: [savedNainaiMsg], hasMore: false })
      }
      if (pathname.includes('/attachments/')) {
        return new Response(expectedApng, { headers: { 'Content-Type': 'image/png' } })
      }
      return new Response(null, { status: 404 })
    }) as unknown as typeof fetch)

    window.eval(appScript)
    await vi.waitFor(() => {
      const row = document.querySelector(`[data-msg-id="${savedNainaiMsg.id}"]`)
      expect(row).not.toBeNull()
      const bubbles = row!.querySelectorAll('.bubble')
      expect(bubbles).toHaveLength(3)
      expect(bubbles[0].textContent).toContain('今天也太辛苦啦')
      expect(bubbles[1].textContent).toContain('过来把尾巴借你靠着蹭蹭')
      expect(bubbles[2].classList.contains('bubble-sticker')).toBe(true)
      expect(bubbles[2].querySelector('.message-image.is-sticker img')?.getAttribute('src')).toBe('blob:nainai-apng')
    })
  })
})
