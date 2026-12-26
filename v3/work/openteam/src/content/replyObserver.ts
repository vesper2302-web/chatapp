import type { RoleToBackgroundMessage } from '../group/runtimeProtocol'
import type { ReplyImageSource } from '../group/types'
import { createReplyTimeout } from './replyTimeout'
import { resolveReportableReplyText, type ReportableReplyText } from './reportableReply'
import { keepDeepestResponseContainers } from './responseContainers'
import type { ContentLogger } from './runtimeClient'
import type { RoleSession } from './roleSession'
import type { ChatSiteAdapter } from './sites/types'

type ReplySource = 'observer' | 'timeout-compensation' | 'polling-compensation'

const RESPONSE_DEBOUNCE_MS = 600
const RESPONSE_FINAL_SETTLE_MS = 500
const REPLY_POLL_INTERVAL_MS = 500
const REPLY_TIMEOUT_MS = 120000
const MAX_GENERATING_WAIT_MS = 10 * 60_000
const SHORT_REPLY_MAX_CHARS = 80
const SHORT_REPLY_STABLE_SETTLE_MS = 1400
const INCOMPLETE_REPLY_STABLE_SETTLE_MS = 3500

export interface ReplyObserverController {
  capturePromptReplyBaseline(messageId: string | undefined): void
  clearPromptReplyBaseline(): void
  clearReplyPolling(): void
  startReplyPolling(messageId: string, replyAttemptId: string | undefined): void
  startReplyReporting(): void
  seedStoredRoleReplies(replies: string[] | undefined): void
  resetForAssignedRole(): void
  readFailedPromptReply(messageId: string, preferDom: boolean): Promise<ReportableReplyText>
}

export function createReplyObserver(options: {
  siteAdapter: ChatSiteAdapter
  roleSession: RoleSession
  log: ContentLogger
  sendRuntimeMessage<T>(message: RoleToBackgroundMessage): Promise<T>
  reportRoleError(messageId: string | undefined, reason: string, chatId?: string, roleId?: string, replyAttemptId?: string, detail?: string): void
}): ReplyObserverController {
  const { siteAdapter, roleSession, log } = options
  const promptBaselineContainers = new Map<Element, string>()
  const promptBaselineContainerIds = new Map<string, string>()
  const promptBaselineReplies = new Set<string>()
  const promptBaselineImageKeys = new Set<string>()
  let capturedPrompt: { messageId: string | undefined; conversationId: string } | undefined
  let promptConversationId: string | undefined
  let storedReplies = new Set<string>()
  let replyPollingTimer: number | null = null
  let replyWaitStartedAt = 0
  let reportingPrompt: ReturnType<RoleSession['getActivePrompt']>
  const replyTimeout = createReplyTimeout(REPLY_TIMEOUT_MS, (messageId, failureReason) => {
    const activePrompt = roleSession.getActivePrompt()
    if (activePrompt?.messageId !== messageId) return
    const assignedRole = roleSession.getAssignedRole()
    log.warn('reply-timeout', { messageId, roleId: assignedRole?.roleId, roleName: assignedRole?.roleName, reason: failureReason })

    const { replyAttemptId } = activePrompt
    const generating = isPromptConversation() && siteAdapter.isGenerating()
    if (generating && Date.now() - replyWaitStartedAt < MAX_GENERATING_WAIT_MS) {
      log.warn('reply-timeout:extended-generating', { messageId, roleId: assignedRole?.roleId, roleName: assignedRole?.roleName })
      options
        .sendRuntimeMessage({
          type: 'TEAM_ROLE_STATUS',
          status: 'generating',
          messageId,
          replyAttemptId,
          ...statusIdentityPayload(),
        })
        .catch(error => log.warn('reply-timeout:heartbeat-failed', { messageId, error: error instanceof Error ? error.message : String(error) }))
      replyTimeout.arm(messageId)
      return
    }
    const candidate = findCompensationCandidate()
    if (Date.now() - replyWaitStartedAt < MAX_GENERATING_WAIT_MS && !generating &&
        (reportingPrompt?.messageId === messageId || (candidate && tryReportLatestReply(messageId, candidate)))) {
      replyTimeout.arm(messageId)
      return
    }

    const detail = candidate ? undefined : siteAdapter.collectReplyDiagnostics?.()
    if (detail) log.warn('reply-timeout:dom', { messageId, detail })
    roleSession.clearActivePrompt(messageId)
    const statusIdentity = statusIdentityPayload()
    options
      .sendRuntimeMessage({
        type: 'TEAM_ROLE_STATUS',
        status: 'error',
        messageId,
        replyAttemptId,
        ...statusIdentity,
        error: failureReason,
      })
      .catch(error => log.warn('reply-timeout:status-failed', { error: error instanceof Error ? error.message : String(error) }))
    if (detail) options.reportRoleError(messageId, failureReason, undefined, undefined, replyAttemptId, detail)
    else options.reportRoleError(messageId, failureReason, undefined, undefined, replyAttemptId)
    clearReplyPolling()
  })

  function getConversationId(): string {
    return siteAdapter.getConversationId()
  }

  function capturePromptReplyBaseline(messageId: string | undefined): void {
    clearPromptReplyBaseline()
    const containers = keepDeepestResponseContainers(siteAdapter.getResponseContainers())
    for (const element of containers) {
      const snapshot = readReplySnapshot(element)
      promptBaselineContainers.set(element, snapshot.key)
      if (hasReplySnapshot(snapshot)) promptBaselineReplies.add(snapshot.key)
      for (const image of snapshot.images) {
        promptBaselineImageKeys.add(normalizeImageKeyUrl(image.sourceUrl))
      }
      const containerId = siteAdapter.getResponseContainerId?.(element)
      if (containerId) promptBaselineContainerIds.set(containerId, snapshot.key)
    }
    promptConversationId = getChatGptConversationId()
    capturedPrompt = { messageId, conversationId: getConversationId() }
    log.debug('reply-baseline:captured', {
      messageId,
      conversationId: getConversationId(),
      containerCount: promptBaselineContainers.size,
      replyCount: promptBaselineReplies.size,
    })
  }

  function clearPromptReplyBaseline(): void {
    promptBaselineContainers.clear()
    promptBaselineContainerIds.clear()
    promptBaselineReplies.clear()
    promptBaselineImageKeys.clear()
    promptConversationId = undefined
    capturedPrompt = undefined
  }

  function seedStoredRoleReplies(replies: string[] | undefined): void {
    const validReplies = (replies ?? []).map(reply => reply.trim()).filter(Boolean)
    storedReplies = new Set(validReplies)
    if (validReplies.length === 0) return
    log.debug('reply-history:seeded', { count: validReplies.length, conversationId: getConversationId() })
  }

  function getChatGptConversationId(): string | undefined {
    if (siteAdapter.id !== 'chatgpt') return undefined
    const currentId = siteAdapter.getConversationSnapshot().conversationId
    return currentId?.startsWith('local-chatgpt:') ? undefined : currentId
  }

  function isPromptConversation(): boolean {
    const currentId = getChatGptConversationId()
    // ChatGPT can assign a conversation ID after the first prompt has already been sent.
    if (!promptConversationId && currentId) promptConversationId = currentId
    return !promptConversationId || currentId === promptConversationId
  }

  function isPromptBaselineReply(snapshot: ReplySnapshot, index: number): boolean {
    const containerId = siteAdapter.getResponseContainerId?.(snapshot.element)
    if (containerId && promptBaselineContainerIds.has(containerId)) {
      return promptBaselineContainerIds.get(containerId) === snapshot.key
    }
    for (const [container, baselineKey] of promptBaselineContainers) {
      if (container === snapshot.element || container.contains(snapshot.element)) {
        return baselineKey === snapshot.key
      }
    }
    if (!snapshot.text.trim() && snapshot.images.length > 0 &&
        snapshot.images.every(image => promptBaselineImageKeys.has(normalizeImageKeyUrl(image.sourceUrl)))) {
      return true
    }
    if (index >= promptBaselineContainers.size) return false
    return promptBaselineReplies.has(snapshot.key) || storedReplies.has(snapshot.text.trim())
  }

  function findCompensationCandidate(): ReplySnapshot | undefined {
    if (!isPromptConversation()) return undefined
    if (capturedPrompt && capturedPrompt.conversationId === '__default__') capturedPrompt.conversationId = getConversationId()
    const containers = keepDeepestResponseContainers(siteAdapter.getResponseContainers())
    for (let index = containers.length - 1; index >= 0; index -= 1) {
      const snapshot = readReplySnapshot(containers[index])
      if (hasReplySnapshot(snapshot) && !isPromptBaselineReply(snapshot, index)) return snapshot
    }
    return undefined
  }

  async function readFailedPromptReply(messageId: string, preferDom: boolean): Promise<ReportableReplyText> {
    const captured = capturedPrompt
    const conversationId = getConversationId()
    const sameConversation = siteAdapter.id === 'chatgpt' ? isPromptConversation() : captured?.conversationId === conversationId
    if (captured?.messageId !== messageId || !sameConversation || siteAdapter.isGenerating()) {
      throw new Error('当前页面没有可确认属于这条消息的完整回复')
    }
    const candidate = findCompensationCandidate()
    if (!candidate) throw new Error('当前页面还没有这条消息的新回复')
    const reply = await resolveReportableReplyText(siteAdapter, candidate.element, candidate.text, log, { preferDom })
    if (capturedPrompt !== captured || getConversationId() !== conversationId || siteAdapter.isGenerating()) {
      throw new Error('网页对话已切换，请重新拉取')
    }
    return reply
  }

  function clearReplyPolling(): void {
    replyTimeout.clear()
    if (replyPollingTimer) {
      window.clearTimeout(replyPollingTimer)
      replyPollingTimer = null
    }
  }

  function normalizedReplyLength(text: string): number {
    return text.replace(/\s+/g, '').length
  }

  function isVeryShortReply(text: string): boolean {
    const length = normalizedReplyLength(text)
    return length > 0 && length <= SHORT_REPLY_MAX_CHARS
  }

  function isIncompleteShortReply(text: string): boolean {
    const trimmed = text.trim()
    if (!trimmed || trimmed.length > SHORT_REPLY_MAX_CHARS) return false
    const pairs: Array<[string, string]> = [['（', '）'], ['(', ')'], ['「', '」'], ['【', '】'], ['“', '”']]
    for (const [open, close] of pairs) {
      if (trimmed.split(open).length > trimmed.split(close).length) return true
    }
    if (/[，,、：:；;—-]$/.test(trimmed)) return true
    if (trimmed.length <= 24 && /[，,、]/.test(trimmed) && !/[。！？!?~～…）)」】”]$/.test(trimmed)) return true
    return false
  }

  function requiredShortReplySettleMs(text: string): number {
    return isIncompleteShortReply(text) ? INCOMPLETE_REPLY_STABLE_SETTLE_MS : SHORT_REPLY_STABLE_SETTLE_MS
  }

  function startReplyPolling(messageId: string, replyAttemptId: string | undefined): void {
    if (!isCurrentPrompt(messageId, replyAttemptId)) return
    clearReplyPolling()
    replyWaitStartedAt = Date.now()
    replyTimeout.arm(messageId)

    let stableKey = ''
    let stableSince = 0

    const schedule = () => {
      replyPollingTimer = window.setTimeout(tick, REPLY_POLL_INTERVAL_MS)
    }

    const resetStableCandidate = () => {
      stableKey = ''
      stableSince = 0
    }

    const tick = () => {
      replyPollingTimer = null

      const activePrompt = roleSession.getActivePrompt()
      if (activePrompt?.messageId !== messageId || activePrompt.replyAttemptId !== replyAttemptId) {
        clearReplyPolling()
        return
      }

      const candidate = findCompensationCandidate()
      if (!candidate) {
        resetStableCandidate()
        schedule()
        return
      }

      const timestamp = Date.now()
      const generating = siteAdapter.isGenerating()
      if (candidate.key !== stableKey) {
        stableKey = candidate.key
        stableSince = timestamp
        log.debug('reply-poll:candidate', { messageId, textLength: candidate.text.length, imageCount: candidate.images.length })
        schedule()
        return
      }

      const stableDuration = timestamp - stableSince
      if (stableDuration < RESPONSE_FINAL_SETTLE_MS) {
        schedule()
        return
      }
      if (generating) {
        log.debug('reply-poll:defer-generating', { messageId, stableDuration, textLength: candidate.text.length })
        schedule()
        return
      }
      if (candidate.text && isVeryShortReply(candidate.text) && stableDuration < requiredShortReplySettleMs(candidate.text)) {
        log.debug('reply-poll:defer-short', {
          messageId,
          stableDuration,
          textLength: candidate.text.length,
          normalizedLength: normalizedReplyLength(candidate.text),
        })
        schedule()
        return
      }

      void resolveAndReport(messageId, replyAttemptId, candidate.element, candidate.text, 'polling-compensation')
        .finally(() => {
          if (isCurrentPrompt(messageId, replyAttemptId)) schedule()
        })
    }

    schedule()
  }

  function isCurrentPrompt(messageId: string, replyAttemptId: string | undefined): boolean {
    const active = roleSession.getActivePrompt()
    return active?.messageId === messageId && active.replyAttemptId === replyAttemptId
  }

  async function resolveAndReport(
    messageId: string,
    replyAttemptId: string | undefined,
    element: Element,
    text: string,
    source: ReplySource,
  ): Promise<void> {
    const assignedRole = roleSession.getAssignedRole()
    if (!assignedRole || !isCurrentPrompt(messageId, replyAttemptId) ||
        (reportingPrompt?.messageId === messageId && reportingPrompt.replyAttemptId === replyAttemptId)) return

    const prompt = { messageId, replyAttemptId }
    reportingPrompt = prompt
    try {
      // Background site tabs cannot reliably read the clipboard.
      const preferDom = assignedRole.hostTabId !== undefined
      const reply = await resolveReportableReplyText(siteAdapter, element, text, log, { preferDom })
      if (!isCurrentPrompt(messageId, replyAttemptId) || !isPromptConversation()) return
      const freshImages = reply.images?.filter(image => !promptBaselineImageKeys.has(normalizeImageKeyUrl(image.sourceUrl)))
      const reportedImages = freshImages && freshImages.length > 0 ? freshImages : (reply.text.trim() ? undefined : reply.images)

      const snapshot = siteAdapter.getConversationSnapshot()
      const response = await options.sendRuntimeMessage<{ ok?: boolean; ignored?: boolean; reason?: string; error?: string }>({
        type: 'TEAM_ROLE_REPLY',
        chatId: roleSession.getAssignedChatId(assignedRole),
        roleId: assignedRole.roleId,
        messageId,
        replyAttemptId,
        content: reply.text,
        contentFormat: reply.contentFormat,
        images: reportedImages,
        conversationId: snapshot.conversationId,
        conversationUrl: snapshot.conversationUrl,
      })
      if (response?.ok !== true) throw new Error(response?.error ?? 'Missing reply acknowledgment')
      if (!isCurrentPrompt(messageId, replyAttemptId)) return

      roleSession.clearActivePrompt(messageId)
      clearPromptReplyBaseline()
      clearReplyPolling()
      if (response.ignored) {
        log.warn('reply:ignored', { messageId, replyAttemptId, reason: response.reason })
        return
      }
      log.info('reply:accepted', { messageId, textLength: reply.text.length, roleId: assignedRole.roleId, source })
      if (assignedRole.hostTabId === undefined) {
        await options.sendRuntimeMessage({ type: 'TEAM_ROLE_STATUS', status: 'idle', ...statusIdentityPayload() })
      }
    } catch (error) {
      log.warn('reply:report-failed', { messageId, replyAttemptId, error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (reportingPrompt === prompt) reportingPrompt = undefined
    }
  }

  function statusIdentityPayload(): { chatId?: string; roleId?: string } {
    const assignedRole = roleSession.getAssignedRole()
    const chatId = roleSession.getAssignedChatId(assignedRole)
    const roleId = assignedRole?.roleId
    return {
      ...(chatId ? { chatId } : {}),
      ...(roleId ? { roleId } : {}),
    }
  }

  function tryReportLatestReply(messageId: string, reply: ReplySnapshot): boolean {
    const assignedRole = roleSession.getAssignedRole()
    if (!assignedRole) return false

    const source = 'timeout-compensation'
    log.warn('reply:compensated', { messageId, textLength: reply.text.length, roleId: assignedRole.roleId, source })
    void resolveAndReport(messageId, roleSession.getActiveReplyAttemptId(), reply.element, reply.text, source)
    return true
  }

  function observeResponseContainers(onStableText: (text: string, element: Element) => void): void {
    let debounceTimer: number | null = null
    const pendingContainers = new Set<Element>()
    const shortReplyCandidates = new WeakMap<Element, { text: string; since: number }>()

    function trackShortReplyCandidate(container: Element): void {
      const text = siteAdapter.readResponseText(container)
      if (!isVeryShortReply(text)) {
        shortReplyCandidates.delete(container)
        return
      }

      const current = shortReplyCandidates.get(container)
      if (current?.text === text) return
      shortReplyCandidates.set(container, { text, since: Date.now() })
    }

    function shouldDeferShortReply(container: Element, text: string): boolean {
      if (!isVeryShortReply(text)) {
        shortReplyCandidates.delete(container)
        return false
      }

      const current = shortReplyCandidates.get(container)
      if (!current || current.text !== text) {
        shortReplyCandidates.set(container, { text, since: Date.now() })
        return true
      }

      const stableDuration = Date.now() - current.since
      if (stableDuration >= requiredShortReplySettleMs(text)) {
        shortReplyCandidates.delete(container)
        return false
      }

      log.debug('observer:defer-short', {
        stableDuration,
        textLength: text.length,
        normalizedLength: normalizedReplyLength(text),
      })
      return true
    }

    function flush(): void {
      if (debounceTimer) {
        window.clearTimeout(debounceTimer)
        debounceTimer = null
      }

      const pendingCount = pendingContainers.size
      const containers = keepDeepestResponseContainers([...pendingContainers])
      const snapshots = containers.map(element => readReplySnapshot(element)).filter(hasReplySnapshot)
      log.debug('observer:flush', { pending: pendingCount, kept: containers.length, snapshots: snapshots.length })
      pendingContainers.clear()

      window.setTimeout(() => {
        const generating = siteAdapter.isGenerating()
        for (const snapshot of snapshots) {
          if (!snapshot.element.isConnected) continue

          const current = readReplySnapshot(snapshot.element)
          if (!hasReplySnapshot(current)) continue

          if (generating || current.key !== snapshot.key) {
            log.debug('observer:defer-unstable', {
              generating,
              previousLength: snapshot.text.length,
              currentLength: current.text.length,
            })
            schedule(snapshot.element)
            continue
          }

          if (current.text && shouldDeferShortReply(snapshot.element, current.text)) {
            schedule(snapshot.element)
            continue
          }

          log.debug('observer:stable', { textLength: current.text.length, imageCount: current.images.length })
          onStableText(current.text, snapshot.element)
        }
      }, RESPONSE_FINAL_SETTLE_MS)
    }

    function schedule(container: Element): void {
      trackShortReplyCandidate(container)
      pendingContainers.add(container)

      if (debounceTimer) window.clearTimeout(debounceTimer)
      debounceTimer = window.setTimeout(flush, RESPONSE_DEBOUNCE_MS)
    }

    function inspectNode(node: Node): void {
      if (node.nodeType === Node.TEXT_NODE) {
        const container = siteAdapter.findResponseContainer((node as Text).parentElement)
        if (container) schedule(container)
        return
      }

      if (node.nodeType !== Node.ELEMENT_NODE) return

      const element = node as Element
      const container = siteAdapter.findResponseContainer(element)
      if (container) {
        schedule(container)
        return
      }

      for (const responseContainer of siteAdapter.getResponseContainers()) {
        if (element.contains(responseContainer)) schedule(responseContainer)
      }
    }

    new MutationObserver(mutations => {
      for (const mutation of mutations) {
        if (mutation.type === 'characterData' || mutation.type === 'attributes') {
          inspectNode(mutation.target)
          continue
        }

        mutation.addedNodes.forEach(inspectNode)
        if (mutation.removedNodes.length && mutation.target instanceof Element) {
          const container = siteAdapter.findResponseContainer(mutation.target)
          if (container) schedule(container)
        }
      }
    }).observe(document, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['src', 'srcset', 'data-src', 'hidden', 'aria-hidden', 'aria-busy', 'data-testid', 'data-turn', 'data-message-author-role',
        'data-chatgpt-search-unit-key', 'data-content-search-unit-key', 'data-markdown-text-style'],
    })

    requestAnimationFrame(() => {
      siteAdapter.getResponseContainers().forEach(schedule)
    })
  }

  function startReplyReporting(): void {
    observeResponseContainers((text, element) => {
      const assignedRole = roleSession.getAssignedRole()
      if (!assignedRole) return

      const messageId = roleSession.getActiveMessageId()
      if (!messageId) {
        log.debug('reply:skipped-no-active-message', { textLength: text.length, roleId: assignedRole.roleId })
        return
      }
      if (findCompensationCandidate()?.element !== element) return

      void resolveAndReport(messageId, roleSession.getActiveReplyAttemptId(), element, text, 'observer')
    })
  }

  function resetForAssignedRole(): void {
    storedReplies.clear()
    clearPromptReplyBaseline()
    clearReplyPolling()
  }

  function readReplySnapshot(element: Element): ReplySnapshot {
    const text = siteAdapter.readResponseText(element)
    const images = siteAdapter.readResponseImages?.(element) ?? []
    return {
      element,
      text,
      images,
      key: buildReplyKey(text, images),
    }
  }

  return {
    capturePromptReplyBaseline,
    clearPromptReplyBaseline,
    clearReplyPolling,
    startReplyPolling,
    startReplyReporting,
    seedStoredRoleReplies,
    resetForAssignedRole,
    readFailedPromptReply,
  }
}

interface ReplySnapshot {
  element: Element
  text: string
  images: ReplyImageSource[]
  key: string
}

function hasReplySnapshot(snapshot: ReplySnapshot): boolean {
  return Boolean(snapshot.text.trim() || snapshot.images.length > 0)
}

const VOLATILE_IMAGE_QUERY_PARAMS = new Set([
  'sig', 'st', 'se', 'sp', 'sv', 'sr', 'rsct', 'rscd', 'skoid', 'sktid', 'skt', 'ske', 'sks', 'skv', 'token', 'expires',
])

function normalizeImageKeyUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return rawUrl
    for (const param of [...parsed.searchParams.keys()]) {
      if (VOLATILE_IMAGE_QUERY_PARAMS.has(param.toLowerCase())) parsed.searchParams.delete(param)
    }
    return parsed.href
  } catch {
    return rawUrl
  }
}

function buildReplyKey(text: string, images: ReplyImageSource[]): string {
  return `${text.trim()}\u0000${images.map(image => normalizeImageKeyUrl(image.sourceUrl)).sort().join('\u0000')}`
}
