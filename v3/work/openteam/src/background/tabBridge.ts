import { getDefaultChatSiteUrlForRole, normalizeSiteUrl } from '../group/conversationUrl'
import type { AssignRoleMessage } from '../group/runtimeProtocol'
import type { ChatSite, OpenTeamStore, RuntimeFrameBinding } from '../group/types'
import type { RuntimeFrameRegistry } from './runtimeFrames'
import { getChatMessages, getChatRoles } from './storeAccess'

export type TabPageReset = <T>(
  chatId: string,
  save: (suspend: (roleId: string) => void) => Promise<T>,
  targets: (saved: T) => Array<{ roleId: string; url: string }>,
) => Promise<T>

export function createTabBridge(options: {
  loadStore(): Promise<OpenTeamStore>
  runtimeFrames: RuntimeFrameRegistry
  log: { warn(event: string, details: Record<string, unknown>): void }
}) {
  const { runtimeFrames } = options
  let queue = Promise.resolve()

  async function reconcile(chatId?: string, boundRoleId?: string): Promise<void> {
    const store = await options.loadStore()
    if (!store.settings.agentControlEnabled || (!boundRoleId && chatId && chatId !== store.currentChatId)) return
    const id = chatId ?? store.currentChatId
    const chat = id && store.chatsById[id]
    if (!chat) return
    const roles = getChatRoles(store, chat).filter(role => role.modelSource !== 'external' && (!boundRoleId || role.id === boundRoleId))
    if (!roles.length) return

    const tabs = await chrome.tabs.query({})
    const messages = getChatMessages(store, chat)
    await Promise.allSettled(roles.map(async role => {
      const site = role.chatSite ?? store.settings.defaultChatSite
      const explicitUrl = normalizeSiteUrl(role.siteBinding?.url, site)
      const rememberedUrl = explicitUrl && role.siteBinding?.mode === 'entry' ? normalizeSiteUrl(role.lastConversationUrl, site) : undefined
      const current = runtimeFrames.getByRole(chat.id, role.id)
      const currentTab = current?.frameId === 0 ? tabs.find(tab => tab.id === current.tabId) : undefined
      const currentUrl = siteUrl(currentTab, site)
      if (currentTab?.status === 'loading' && !currentTab.url && !currentTab.pendingUrl) return
      const keepCurrent = currentUrl && (current?.resetting || !explicitUrl || role.siteBinding?.mode === 'entry' || samePath(currentUrl, explicitUrl))
      if (keepCurrent && current?.ready) return
      if ((boundRoleId || current?.resetting) && !keepCurrent) return

      const candidates = tabs.filter(tab => {
        const url = siteUrl(tab, site)
        if (tab.id === undefined || !url) return false
        if (explicitUrl && !samePath(url, explicitUrl) && !(rememberedUrl && samePath(url, rememberedUrl))) return false
        const owner = runtimeFrames.getByAddress(tab.id, 0)
        return !owner || (owner.chatId === chat.id ? owner.roleId === role.id : store.rolesById[owner.roleId]?.status !== 'thinking')
      })
      const exactTab = explicitUrl && candidates.find(tab => siteUrl(tab, site) === explicitUrl)
      const samePathTab = explicitUrl && candidates.find(tab => samePath(siteUrl(tab, site)!, explicitUrl))
      try {
        const tab = (keepCurrent ? currentTab : undefined) || exactTab || samePathTab || candidates.find(tab => tab.active && !tab.discarded) || candidates.find(tab => !tab.discarded) || candidates[0]
          || await chrome.tabs.create({ url: explicitUrl ?? getDefaultChatSiteUrlForRole(role, site), active: false })
        if (tab.id === undefined) return
        if (current?.tabId !== tab.id || current.frameId !== 0) {
          runtimeFrames.bind({ chatId: chat.id, roleId: role.id, tabId: tab.id, frameId: 0, ready: false, lastSeenAt: Date.now(), documentId: current?.documentId })
        }
        if (tab.discarded) {
          await chrome.tabs.reload(tab.id)
          return
        }
        if (tab.status === 'loading') return

        await withTimeout(assignTab(tab.id, site, {
          type: 'TEAM_ASSIGN_ROLE', chatId: chat.id, roleId: role.id, hostTabId: tab.id,
          siteBinding: role.siteBinding,
          storedReplies: messages.filter(message => message.type === 'assistant' && message.roleId === role.id && message.content.trim())
            .slice(-100).map(message => message.content),
        }), 4500)
      } catch (error) {
        options.log.warn('tab-bridge:assignment-failed', { chatId: chat.id, roleId: role.id, error: String(error) })
      }
    }))
  }

  function enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run)
    queue = next.then(() => undefined, () => undefined)
    return next
  }

  function sync(chatId?: string): Promise<void> {
    return enqueue(() => reconcile(chatId))
  }

  const resetPages: TabPageReset = (chatId, save, targets) => enqueue(async () => {
    const suspended = new Map<string, RuntimeFrameBinding>()
    const saved = await save(roleId => {
      const binding = runtimeFrames.getByRole(chatId, roleId)
      if (binding) {
        suspended.set(roleId, binding)
        runtimeFrames.bind({ ...binding, resetting: true, ready: false })
      }
    }).catch(error => {
      for (const binding of suspended.values()) {
        if (runtimeFrames.getByRole(chatId, binding.roleId)?.resetting) runtimeFrames.bind(binding)
      }
      throw error
    })
    const results = await Promise.allSettled(targets(saved).map(async ({ roleId, url }) => {
      const binding = runtimeFrames.getByRole(chatId, roleId)
      if (binding?.frameId === 0) {
        try {
          const tab = await chrome.tabs.update(binding.tabId, { url })
          if (tab?.status === 'complete' && tab.url === url && !tab.pendingUrl) await chrome.tabs.reload(binding.tabId)
          return
        } catch (error) {
          options.log.warn('tab-bridge:navigation-failed', { chatId, roleId, error: String(error) })
        }
      }
      const tab = await chrome.tabs.create({ url, active: false })
      if (tab.id === undefined) throw new Error('无法打开新的对话标签页')
      runtimeFrames.bind({ chatId, roleId, tabId: tab.id, frameId: 0, ready: false, lastSeenAt: Date.now() })
      // A cached page can finish loading before Chrome returns the newly created tab.
      void enqueue(() => reconcile(chatId, roleId)).catch(error =>
        options.log.warn('tab-bridge:assignment-failed', { chatId, roleId, error: String(error) }))
    }))
    const failed = results.find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
    return saved
  })

  function onUpdated(tabId: number, change: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab): Promise<void> | undefined {
    const binding = runtimeFrames.getByAddress(tabId, 0)
    if (binding && change.status === 'loading') runtimeFrames.markReady(binding.chatId, binding.roleId, false, Date.now())
    if (binding && change.status === 'complete') return enqueue(() => reconcile(binding.chatId, binding.roleId))
    if ((change.status === 'complete' || change.url) && (binding || siteUrl(tab, 'chatgpt') || siteUrl(tab, 'gemini'))) return sync()
  }

  return { sync, onUpdated, resetPages }
}

function siteUrl(tab: chrome.tabs.Tab | undefined, site: ChatSite): string | undefined {
  return normalizeSiteUrl(tab?.pendingUrl ?? tab?.url, site)
}

function samePath(left: string, right: string): boolean {
  const path = (url: string) => new URL(url).pathname.replace(/\/+$/, '')
  return path(left) === path(right)
}

async function assignTab(tabId: number, site: ChatSite, message: AssignRoleMessage): Promise<void> {
  const send = () => chrome.tabs.sendMessage(tabId, message, { frameId: 0 })
  let response
  try {
    response = await send()
  } catch (error) {
    if (!/receiving end does not exist|could not establish connection/i.test(String(error))) throw error
    const tab = await chrome.tabs.get(tabId)
    if (!siteUrl(tab, site) || tab.status === 'loading') return
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content.js'] })
    response = await send()
  }
  if (!response?.ok) throw new Error(response?.error ?? 'Tab did not acknowledge role assignment')
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tab_bridge_timeout_${ms}ms`)), ms)
    promise.then(
      value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) },
    )
  })
}
