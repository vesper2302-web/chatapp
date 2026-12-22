import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultStore } from '../group/store'
import type { GroupChat, GroupRole } from '../group/types'
import { createRuntimeFrameRegistry } from './runtimeFrames'
import { createTabBridge } from './tabBridge'

afterEach(() => { vi.unstubAllGlobals() })

function setup(roles: Array<Pick<GroupRole, 'id' | 'chatSite' | 'siteBinding'>>, openTabs: Array<Partial<chrome.tabs.Tab>>) {
  const store = createDefaultStore()
  const chat: GroupChat = { id: 'chat', name: 'Team', mode: 'independent', roleIds: roles.map(role => role.id), messageIds: [], nextMessageSeq: 1, status: 'draft', createdAt: 1, updatedAt: 1 }
  store.currentChatId = chat.id
  store.chatsById[chat.id] = chat
  for (const role of roles) {
    store.rolesById[role.id] = { chatId: chat.id, name: role.id, systemPrompt: '', contextCursor: 0, status: 'loading', createdAt: 1, updatedAt: 1, ...role } as GroupRole
  }
  const runtimeFrames = createRuntimeFrameRegistry()
  const tabs = {
    query: vi.fn(async () => openTabs),
    get: vi.fn(async id => openTabs.find(tab => tab.id === id)),
    create: vi.fn().mockResolvedValue({ id: 99, status: 'loading' }),
    sendMessage: vi.fn(async (tabId: number) => {
      const binding = runtimeFrames.getByAddress(tabId, 0)!
      runtimeFrames.markReady(binding.chatId, binding.roleId, true, 2)
      return { ok: true }
    }),
  }
  const executeScript = vi.fn().mockResolvedValue([])
  vi.stubGlobal('chrome', { tabs, scripting: { executeScript } })
  const bridge = createTabBridge({ loadStore: async () => store, runtimeFrames, log: { warn: vi.fn() } })
  return { bridge, tabs, executeScript, runtimeFrames }
}

describe('direct tab bridge', () => {
  it('reuses a ChatGPT project and a Gemini conversation and injects the existing document on demand', async () => {
    const { bridge, tabs, executeScript, runtimeFrames } = setup([
      { id: 'gpt', chatSite: 'chatgpt', siteBinding: { url: 'https://chatgpt.com/g/project/project', mode: 'entry' } },
      { id: 'gemini', chatSite: 'gemini' },
    ], [
      { id: 1, url: 'https://chatgpt.com/c/other', active: true },
      { id: 2, url: 'https://chatgpt.com/g/project/project?source=sidebar' },
      { id: 3, url: 'https://gemini.google.com/app/conversation' },
    ])
    tabs.sendMessage.mockRejectedValueOnce(new Error('Could not establish connection. Receiving end does not exist.'))

    await bridge.sync('chat')

    expect(tabs.create).not.toHaveBeenCalled()
    expect(executeScript.mock.calls).toEqual([[{ target: { tabId: 2, frameIds: [0] }, files: ['content.js'] }]])
    expect(tabs.sendMessage).toHaveBeenCalledWith(2, expect.objectContaining({ type: 'TEAM_ASSIGN_ROLE', roleId: 'gpt', hostTabId: 2 }), { frameId: 0 })
    expect(tabs.sendMessage).toHaveBeenCalledWith(3, expect.objectContaining({ type: 'TEAM_ASSIGN_ROLE', roleId: 'gemini', hostTabId: 3 }), { frameId: 0 })
    expect(runtimeFrames.list()).toEqual([
      expect.objectContaining({ tabId: 2, frameId: 0, ready: true }),
      expect.objectContaining({ tabId: 3, frameId: 0, ready: true }),
    ])
  })

  it('creates an inactive tab for an unmatched explicit conversation and rebinds after reload', async () => {
    const url = 'https://gemini.google.com/app/target'
    const openTabs = [{ id: 3, url: 'https://gemini.google.com/app/other' }]
    const { bridge, tabs, runtimeFrames } = setup([
      { id: 'gemini', chatSite: 'gemini', siteBinding: { url, mode: 'conversation' } },
    ], openTabs)
    await bridge.sync()
    expect(tabs.create.mock.calls).toEqual([[{ url, active: false }]])
    expect(runtimeFrames.getByAddress(99, 0)?.ready).toBe(false)

    const opened = { id: 99, url }
    openTabs.push(opened)
    const tab = opened as chrome.tabs.Tab
    await bridge.onUpdated(99, { status: 'complete' }, tab)
    expect(runtimeFrames.getByAddress(99, 0)?.ready).toBe(true)
    bridge.onUpdated(99, { status: 'loading' }, tab)
    expect(runtimeFrames.getByAddress(99, 0)?.ready).toBe(false)
    await bridge.onUpdated(99, { status: 'complete' }, tab)
    expect(tabs.sendMessage).toHaveBeenCalledTimes(2)
    expect(tabs.create).toHaveBeenCalledTimes(1)
  })

  it('creates a fresh tab on reset when the role has no binding, even with an old conversation open', async () => {
    const { bridge, tabs, runtimeFrames } = setup([{ id: 'gemini', chatSite: 'gemini' }], [
      { id: 3, url: 'https://gemini.google.com/app/old' },
    ])
    const url = 'https://gemini.google.com/app'
    await bridge.resetPages('chat', async suspend => { suspend('gemini'); return url }, saved => [{ roleId: 'gemini', url: saved }])
    expect(tabs.create).toHaveBeenCalledWith({ url, active: false })
    expect(runtimeFrames.getByRole('chat', 'gemini')).toMatchObject({ tabId: 99, ready: false })
  })
})
