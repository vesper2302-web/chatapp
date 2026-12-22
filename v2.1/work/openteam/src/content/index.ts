import type { BackgroundToRoleMessage, FrameRoleReadyResponse, RoleToBackgroundMessage } from '../group/runtimeProtocol'
import { createConversationMonitor, type ConversationMonitor } from './conversationMonitor'
import { registerFrameRoleHandshake } from './frameHandshake'
import { isDirectEmbeddedFrame, isEmbeddedFrame } from './frameEnvironment'
import { waitBeforePromptInput, PROMPT_INPUT_DELAY_MS } from './promptDelay'
import { promptStatusMessage } from './promptStatus'
import { createReplyObserver, type ReplyObserverController } from './replyObserver'
import { readResyncReplyText, resolveReportableReplyText } from './reportableReply'
import { findGeminiRelayAnswer } from './sites/gemini'
import { contentLog as log, sendRuntimeMessage, type ContentRuntimeMessage } from './runtimeClient'
import { createRoleSession } from './roleSession'
import { getActiveChatSiteAdapter } from './sites'
import type { SiteStatusInfo } from './sites/types'

const OPEN_TEAM_LOADED_KEY = '__OPENTEAM_LOADED__'

const siteAdapter = getActiveChatSiteAdapter()

type SendPrompt = Extract<BackgroundToRoleMessage, { type: 'TEAM_SEND_PROMPT' }>
type PromptSendResult = { ok: true; messageId: string; skipped?: boolean } | { ok: false; messageId: string; error: string }
type PromptAttempt = { response: Promise<PromptSendResult>; result?: PromptSendResult }
const promptSends = new Map<string, {
  latest: PromptAttempt
  attempts: Map<string | undefined, PromptAttempt>
}>()

let replyObserver: ReplyObserverController | undefined
let conversationMonitor: ConversationMonitor | undefined
let lastReportedStatus: SiteStatusInfo | undefined
let directDocumentId: string | undefined

const roleSession = createRoleSession({
  siteAdapter,
  log,
  onAssigned() {
    replyObserver?.resetForAssignedRole()
    conversationMonitor?.reportConversationUpdate(true)
  },
})

conversationMonitor = createConversationMonitor({
  siteAdapter,
  roleSession,
  log,
  sendRuntimeMessage: message => sendBackgroundMessage(message),
})

replyObserver = createReplyObserver({
  siteAdapter,
  roleSession,
  log,
  sendRuntimeMessage: message => sendBackgroundMessage(message),
  reportRoleError,
})

function collectPromptDiagnostics(): Record<string, unknown> {
  return {
    site: siteAdapter.id,
    assignedRole: roleSession.getAssignedRole(),
    ...siteAdapter.collectPromptDiagnostics(),
  }
}

function sendBackgroundMessage<T>(message: RoleToBackgroundMessage): Promise<T> {
  return sendRuntimeMessage<T>(message.type === 'TEAM_ROLE_REPLY' && roleSession.getAssignedRole()?.hostTabId !== undefined
    ? { ...message, type: 'TEAM_REPLY_RECEIVED' }
    : message, log)
}

async function reportDirectRoleReady(status = getCurrentSiteStatus()): Promise<FrameRoleReadyResponse | undefined> {
  const role = roleSession.getAssignedRole()
  if (role?.hostTabId === undefined) return

  const ready = siteAdapter.hasComposer?.() ?? (status.status === 'ready' || status.status === 'generating')
  const response = await sendBackgroundMessage<FrameRoleReadyResponse>({
    type: 'TEAM_ROLE_READY', chatId: role.chatId, roleId: role.roleId,
    hostTabId: role.hostTabId, siteId: siteAdapter.id, ready,
    ...(directDocumentId ? { documentId: directDocumentId } : {}),
    ...siteAdapter.getConversationSnapshot(),
  })
  directDocumentId = response?.documentId ?? directDocumentId
  return response
}

function startStatusHeartbeat(): void {
  const HEARTBEAT_INTERVAL_MS = 5000

  setInterval(() => {
    try {
      const currentStatus = getCurrentSiteStatus()
      reportDirectRoleReady(currentStatus).catch(error => log.debug('direct-role:heartbeat-failed', { error: String(error) }))
      if (!isEmbeddedFrame() && !roleSession.getAssignedRole()) return

      // Only report if the status or detail has changed to avoid spamming the background
      if (
        !lastReportedStatus ||
        currentStatus.status !== lastReportedStatus.status ||
        currentStatus.detail !== lastReportedStatus.detail
      ) {
        lastReportedStatus = currentStatus
        sendBackgroundMessage<{ ok?: boolean }>({
          type: 'TEAM_SITE_STATUS_UPDATE',
          siteId: siteAdapter.id,
          status: currentStatus.status,
          detail: currentStatus.detail,
        }).then(response => {
          if (response?.ok === false && lastReportedStatus === currentStatus) lastReportedStatus = undefined
        }).catch(error => {
          if (lastReportedStatus === currentStatus) lastReportedStatus = undefined
          log.warn('status-heartbeat:report-failed', { error: error instanceof Error ? error.message : String(error) })
        })
      }
    } catch (error) {
      log.warn('status-heartbeat:check-failed', { error: error instanceof Error ? error.message : String(error) })
    }
  }, HEARTBEAT_INTERVAL_MS)
}

function getCurrentSiteStatus(): SiteStatusInfo {
  if (siteAdapter.checkStatus) return siteAdapter.checkStatus()
  return {
    status: siteAdapter.isGenerating() ? 'generating' : 'ready',
    timestamp: Date.now(),
  }
}

async function fillAndSend(content: string, autoSend = true, images?: SendPrompt['images']): Promise<void> {
  log.info('fill-send:start', { site: siteAdapter.id, contentLength: content.length, autoSend, diagnostics: collectPromptDiagnostics() })
  if (images?.length) await siteAdapter.fillAndSend(content, autoSend, images)
  else await siteAdapter.fillAndSend(content, autoSend)
  log.info('fill-send:done', { site: siteAdapter.id, contentLength: content.trim().length, autoSend })
}

function reportRoleError(
  messageId: string | undefined,
  reason: string,
  chatId = roleSession.getAssignedChatId(),
  roleId = roleSession.getAssignedRole()?.roleId || '',
  replyAttemptId = roleSession.getActiveReplyAttemptId(),
  detail?: string,
): void {
  const assignedRole = roleSession.getAssignedRole()
  if (!chatId || !roleId) {
    log.warn('role-error:skipped-missing-identity', { messageId, reason, assignedRole })
    return
  }

  log.warn('role-error:report', { chatId, roleId, messageId, reason, diagnostics: collectPromptDiagnostics() })
  sendBackgroundMessage({
    type: 'TEAM_ROLE_ERROR',
    chatId,
    roleId,
    messageId,
    replyAttemptId,
    reason,
    ...(detail ? { detail } : {}),
  }).catch(error => log.warn('role-error:failed', { error: error instanceof Error ? error.message : String(error) }))
}

function registerMessageHandlers(): void {
  chrome.runtime.onMessage.addListener((message: ContentRuntimeMessage, _sender, sendResponse) => {
    if (message?.type === 'TEAM_ASSIGN_ROLE') {
      if (isEmbeddedFrame()) return false
      const previous = roleSession.getAssignedRole()
      roleSession.assignRole({ chatId: message.chatId, roleId: message.roleId, hostTabId: message.hostTabId })
      if (previous?.chatId !== message.chatId || previous.roleId !== message.roleId) {
        replyObserver?.seedStoredRoleReplies(message.storedReplies)
        lastReportedStatus = undefined
      }
      void reportDirectRoleReady().catch(error =>
        log.warn('direct-role-ready:failed', { error: String(error) }),
      )
      sendResponse({ ok: true })
      return false
    }

    if (!isEmbeddedFrame() && message && ['TEAM_SEND_PROMPT', 'TEAM_STOP_GENERATION', 'TEAM_RESYNC_REPLY'].includes(message.type)) {
      const role = roleSession.getAssignedRole()
      if (role?.chatId !== message.chatId || role?.roleId !== message.roleId) {
        sendResponse({ ok: false, error: 'direct_role_mismatch' })
        return false
      }
    }

    if (message?.type === 'TEAM_SEND_PROMPT') {
      handleSendPromptMessage(message, sendResponse)
      return true
    }

    if (message?.type === 'TEAM_STOP_GENERATION') {
      handleStopGenerationMessage(message, sendResponse)
      return true
    }

    if (message?.type === 'TEAM_RESYNC_REPLY') {
      handleResyncReplyMessage(message, sendResponse)
      return true
    }

    return false
  })
}

function handleResyncReplyMessage(message: Extract<BackgroundToRoleMessage, { type: 'TEAM_RESYNC_REPLY' }>, sendResponse: (response?: unknown) => void): void {
  log.warn('message:resync-reply:start', {
    chatId: message.chatId,
    roleId: message.roleId,
    messageId: message.messageId,
    currentContentLength: message.currentContent?.length ?? 0,
  })

  const preferDom = roleSession.getAssignedRole()?.hostTabId !== undefined
  const activeAtRead = roleSession.getActivePrompt()
  async function readReply() {
    if (!message.sourceMessageId) return readResyncReplyText(siteAdapter, message.currentContent, log, { preferDom })
    if (siteAdapter.isGenerating()) throw new Error('role_busy')
    if (message.geminiRelay && siteAdapter.id === 'gemini' && document.querySelector('[id^="user-query-content-"]'))
      return readGeminiRelay(message.geminiRelay)
    if (!replyObserver) throw new Error('当前页面没有这条消息的回复记录')
    return replyObserver.readFailedPromptReply(message.sourceMessageId, preferDom)
  }
  async function readGeminiRelay({ prompt, conversationId }: { prompt: string; conversationId: string }) {
    const matches = () => siteAdapter.getConversationId() === conversationId && !siteAdapter.isGenerating()
    const node = matches() && findGeminiRelayAnswer(prompt)
    if (!node) throw new Error('没有找到唯一对应的 Gemini 回复')
    const text = siteAdapter.readResponseText(node)
    const reply = await resolveReportableReplyText(siteAdapter, node, text, log, { preferDom: true })
    if (!matches() || node !== findGeminiRelayAnswer(prompt) || siteAdapter.readResponseText(node) !== text)
      throw new Error('网页对话已变化，请重新拉取')
    return reply
  }
  readReply()
    .then(reply => {
      log.warn('message:resync-reply:read', {
        chatId: message.chatId,
        roleId: message.roleId,
        messageId: message.messageId,
        contentLength: reply.text.length,
        contentFormat: reply.contentFormat,
      })
      const snapshot = siteAdapter.getConversationSnapshot()
      return sendBackgroundMessage({
        type: 'TEAM_ROLE_REPLY_RESYNC',
        chatId: message.chatId,
        roleId: message.roleId,
        messageId: message.messageId,
        content: reply.text,
        contentFormat: reply.contentFormat,
        images: reply.images,
        conversationId: snapshot.conversationId,
        conversationUrl: snapshot.conversationUrl,
      })
    })
    .then(response => {
      const responseRecord = typeof response === 'object' && response !== null ? response as Record<string, unknown> : undefined
      if (responseRecord?.ok === true && activeAtRead && activeAtRead.messageId === message.sourceMessageId &&
          roleSession.getActivePrompt()?.replyAttemptId === activeAtRead.replyAttemptId &&
          roleSession.getActivePrompt()?.messageId === activeAtRead.messageId) {
        roleSession.clearActivePrompt(activeAtRead.messageId)
        replyObserver?.clearPromptReplyBaseline()
        replyObserver?.clearReplyPolling()
      }
      log.warn('message:resync-reply:reported', {
        chatId: message.chatId,
        roleId: message.roleId,
        messageId: message.messageId,
        ok: responseRecord?.ok,
        hasStore: Boolean(responseRecord?.store),
      })
      sendResponse(response ?? { ok: true })
    })
    .catch(error => {
      const reason = error instanceof Error ? error.message : String(error)
      log.warn('message:resync-reply:failed', { messageId: message.messageId, error: reason, diagnostics: collectPromptDiagnostics() })
      sendResponse({ ok: false, error: reason })
    })
}

function handleStopGenerationMessage(message: Extract<BackgroundToRoleMessage, { type: 'TEAM_STOP_GENERATION' }>, sendResponse: (response?: unknown) => void): void {
  const activePrompt = roleSession.getActivePrompt()
  log.info('message:stop-generation', {
    chatId: message.chatId,
    roleId: message.roleId,
    messageId: message.messageId,
    activeMessageId: activePrompt?.messageId,
  })

  if (
    activePrompt &&
    ((message.messageId && activePrompt.messageId !== message.messageId) ||
      (message.replyAttemptId && activePrompt.replyAttemptId && activePrompt.replyAttemptId !== message.replyAttemptId))
  ) {
    sendResponse({ ok: false, error: '当前回复已经切换，停止请求已过期' })
    return
  }

  siteAdapter
    .stopGenerating()
    .then(stopped => {
      if (!stopped) {
        sendResponse({ ok: false, error: '当前页面没有可点击的停止按钮' })
        return
      }

      roleSession.clearActivePrompt(message.messageId)
      replyObserver?.clearPromptReplyBaseline()
      replyObserver?.clearReplyPolling()
      sendResponse({ ok: true })
    })
    .catch(error => {
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
    })
}

function handleSendPromptMessage(message: SendPrompt, sendResponse: (response?: unknown) => void): void {
  const chatId = message.chatId || roleSession.getAssignedChatId()
  const roleId = message.roleId || roleSession.getAssignedRole()?.roleId || ''
  const { messageId, replyAttemptId } = message
  const key = JSON.stringify([chatId, roleId, messageId])
  const delivery = promptSends.get(key)
  const knownAttempt = delivery?.attempts.get(replyAttemptId)
  const latest = delivery?.latest
  const canStartNewAttempt = latest?.result && (message.manualRetry || (!latest.result.ok && latest.result.error !== 'delivery_unknown'))
  const duplicate = knownAttempt ?? (!canStartNewAttempt ? latest : undefined)
  if (duplicate && delivery) {
    const activeAttemptId = roleSession.getActiveReplyAttemptId()
    const canResume = !knownAttempt && message.isRetry && roleSession.getActiveMessageId() === messageId
    const response = duplicate.response.then(result => {
      if (!result.ok) return result
      if (canResume && roleSession.getActiveMessageId() === messageId &&
          roleSession.getActiveReplyAttemptId() === activeAttemptId) {
        roleSession.startPrompt(messageId, replyAttemptId)
        replyObserver?.startReplyPolling(messageId, replyAttemptId)
      }
      return { ...result, skipped: true }
    })
    if (!knownAttempt) delivery.attempts.set(replyAttemptId, duplicate)
    void response.then(sendResponse)
    return
  }

  // Reserve the attempt before touching the editor or changing the reply baseline.
  const attempt: PromptAttempt = {
    response: Promise.resolve().then(() => deliverPrompt(message, chatId, roleId)).then(result => {
      attempt.result = result
      return result
    }),
  }
  const attempts = delivery?.attempts ?? new Map<string | undefined, PromptAttempt>()
  attempts.set(replyAttemptId, attempt)
  promptSends.set(key, { latest: attempt, attempts })
  void attempt.response.then(sendResponse)
}

async function deliverPrompt(message: SendPrompt, promptChatId: string, promptRoleId: string): Promise<PromptSendResult> {
  const { messageId, replyAttemptId } = message
  log.warn('orchestration-diagnostic:content-send-prompt:received', {
    chatId: promptChatId,
    roleId: promptRoleId,
    payloadChatId: message.chatId,
    payloadRoleId: message.roleId,
    messageId: message.messageId,
    replyAttemptId: message.replyAttemptId,
    contentLength: message.content.length,
    autoSend: message.autoSend,
    isRetry: message.isRetry ?? false,
    assignedRole: roleSession.getAssignedRole(),
    assignedChatId: roleSession.getAssignedChatId(),
    diagnostics: collectPromptDiagnostics(),
  })

  const isCurrent = () => roleSession.getActiveMessageId() === messageId && roleSession.getActiveReplyAttemptId() === replyAttemptId
  replyObserver?.capturePromptReplyBaseline(messageId)
  roleSession.startPrompt(messageId, replyAttemptId)
  const embedded = isEmbeddedFrame()
  const reportStatus = (status: 'sending' | 'generating' | 'error', error?: string) => {
    sendBackgroundMessage({ ...promptStatusMessage(status, promptChatId, promptRoleId, error), messageId, replyAttemptId })
      .catch(error => log.warn('message:send-prompt:status-failed', { messageId, error: String(error) }))
  }
  if (embedded) reportStatus('sending')
  log.info('message:send-prompt:delay-before-input', { messageId, delayMs: PROMPT_INPUT_DELAY_MS })
  try {
    await waitBeforePromptInput()
    if (!isCurrent()) throw new Error('direct_role_changed')
    await fillAndSend(message.content, message.autoSend !== false, message.images)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    log.warn('message:send-prompt:failed', { messageId, error: reason, diagnostics: collectPromptDiagnostics() })
    if (reason === 'delivery_unknown') {
      if (isCurrent()) replyObserver?.startReplyPolling(messageId, replyAttemptId)
    } else {
      if (isCurrent()) {
        roleSession.clearActivePrompt(messageId)
        replyObserver?.clearPromptReplyBaseline()
        replyObserver?.clearReplyPolling()
      }
      reportRoleError(messageId, reason, promptChatId, promptRoleId, replyAttemptId)
      reportStatus('error', reason)
    }
    return { ok: false, messageId, error: reason }
  }

  conversationMonitor?.reportConversationUpdate()
  if (promptChatId && promptRoleId) {
    sendBackgroundMessage({
      type: 'TEAM_SEND_ACK', chatId: promptChatId, roleId: promptRoleId, messageId,
      ...(replyAttemptId ? { replyAttemptId } : {}),
    }).catch(error => log.warn('message:send-prompt:ack-failed', { messageId, error: String(error) }))
  }
  if (isCurrent()) {
    if (embedded) reportStatus('generating')
    replyObserver?.startReplyPolling(messageId, replyAttemptId)
  }
  log.info('message:send-prompt:ok', { messageId })
  return { ok: true, messageId }
}

function startOpenTeam(): void {
  const embedded = isEmbeddedFrame()
  const directEmbedded = isDirectEmbeddedFrame()
  log.info('boot', { href: location.href, conversationId: siteAdapter.getConversationId(), embedded, directEmbedded })
  registerMessageHandlers()

  if (embedded) {
    if (directEmbedded) {
      conversationMonitor?.start()
      replyObserver?.startReplyReporting()
      registerFrameRoleHandshake({
        siteAdapter,
        roleSession,
        log,
        seedStoredRoleReplies: replies => replyObserver?.seedStoredRoleReplies(replies),
        sendRuntimeMessage: message => sendBackgroundMessage(message),
      })
      startStatusHeartbeat()
    }
    return
  }

  conversationMonitor?.start()
  replyObserver?.startReplyReporting()
  startStatusHeartbeat()
}

function bootWhenReady(): void {
  if (document.body) {
    startOpenTeam()
    return
  }

  document.addEventListener('DOMContentLoaded', startOpenTeam, { once: true })
}

if (!(window as unknown as Record<string, boolean>)[OPEN_TEAM_LOADED_KEY]) {
  ;(window as unknown as Record<string, boolean>)[OPEN_TEAM_LOADED_KEY] = true
  bootWhenReady()
}
