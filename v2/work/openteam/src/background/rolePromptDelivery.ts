import { buildUnsyncedContext } from '../group/contextSync'
import { contextCharBudgetForRole } from '../group/contextBudget'
import { buildExternalModelPrompt, type ExternalMemoryPatch } from '../group/externalModelContext'
import { buildOrchestrationReviewResponseInstruction } from '../group/orchestrationPrompts'
import { buildPrompt, roleUsesChatGptGptsPersona } from '../group/promptBuilder'
import type { ExternalModelConfig, GroupChat, GroupMessage, GroupRole, MessageReference, OpenTeamStore } from '../group/types'
import { resolveRoleStickerPack, rolePromptAlreadyHasStickerRule, type RoleStickerPack } from '../shared/roleStickers'
import type { PromptDelivery } from './promptDelivery'
import type { RuntimeFrameRegistry } from './runtimeFrames'

export interface ExternalPromptDelivery {
  roleId: string
  chatId: string
  messageId: string
  replyAttemptId: string
  model: ExternalModelConfig
  prompt: string
}

export type PreparedRolePromptDelivery = {
  includesPersona: boolean
  replyAttemptId: string
  roleHistoryCount: number
} & (
  | { delivery: PromptDelivery; externalDelivery?: undefined }
  | { delivery?: undefined; externalDelivery: ExternalPromptDelivery }
)

export interface PrepareRolePromptDeliveryInput {
  store: OpenTeamStore
  chat: GroupChat
  role: GroupRole
  userMessage: GroupMessage
  roles: GroupRole[]
  messages: GroupMessage[]
  reference?: MessageReference
  timestamp: number
  newId(prefix: string): string
  runtimeFrames: Pick<RuntimeFrameRegistry, 'getByRole'>
}

export function prepareRolePromptDelivery(input: PrepareRolePromptDeliveryInput): PreparedRolePromptDelivery {
  const roleHistoryCount = countLocalRoleHistory(input.messages, input.role, input.userMessage.id)
  const includesPersona = input.role.promptMode !== 'relay' && shouldIncludePersonaForPrompt(input.role, roleHistoryCount)
  const replyAttemptId = input.newId('attempt')
  const responseInstruction = responseInstructionForMessage(input.userMessage, input.store.settings.language)
  const maxContextChars = contextCharBudgetForRole(input.store, input.role)

  const unsyncedContext = buildUnsyncedContext(input.chat, input.role, input.messages, input.userMessage, maxContextChars, input.store.settings.language, input.roles)
  if (input.role.promptMode === 'relay') input.role.promptContextSeq = unsyncedContext.latestSeq
  if (isExternalModelRole(input.role)) {
    const model = requireExternalModelForRole(input.store, input.role)
    if (input.role.promptMode === 'relay') {
      return {
        includesPersona, roleHistoryCount, replyAttemptId,
        externalDelivery: {
          roleId: input.role.id, chatId: input.chat.id, messageId: input.userMessage.id, replyAttemptId, model,
          prompt: buildPrompt({ ...input, unsyncedContext }),
        },
      }
    }
    const prompt = buildExternalModelPrompt(input.store, input.chat, input.role, input.userMessage, input.roles, { responseInstruction, maxContextChars })
    if (prompt.memoryPatch) applyExternalMemoryPatch(input.store, prompt.memoryPatch, input.timestamp)
    return {
      includesPersona,
      roleHistoryCount,
      replyAttemptId,
      externalDelivery: {
        roleId: input.role.id,
        chatId: input.chat.id,
        messageId: input.userMessage.id,
        replyAttemptId,
        model,
        prompt: prompt.content,
      },
    }
  }

  const binding = input.runtimeFrames.getByRole(input.chat.id, input.role.id)
  if (!binding?.ready) throw new Error('人员 iframe 尚未就绪，请先恢复人员')
  const userAttachmentIds = input.userMessage.attachments?.filter(attachment => attachment.status === 'ready').map(attachment => attachment.id) ?? []
  const relayedAttachmentRefs = unsyncedContext.messages
    .filter(message => message.roleId !== input.role.id)
    .flatMap(message => (message.attachments ?? [])
      .filter(attachment => attachment.status === 'ready' && attachment.source !== 'local-sticker')
      .map(attachment => ({ messageId: message.id, attachmentId: attachment.id, optional: true })))
  const userAttachmentRefs = userAttachmentIds.map(attachmentId => ({ messageId: input.userMessage.id, attachmentId }))
  // Respect 4-image per-prompt site cap, prioritizing the current user message's images and newest relayed images.
  const maxRelayed = Math.max(0, 4 - userAttachmentRefs.length)
  const combinedAttachmentRefs = [...relayedAttachmentRefs.slice(relayedAttachmentRefs.length - maxRelayed), ...userAttachmentRefs]
  const attachmentIds = userAttachmentIds.length ? userAttachmentIds : undefined
  const attachmentRefs = relayedAttachmentRefs.length && combinedAttachmentRefs.length ? combinedAttachmentRefs : undefined
  const content = buildPrompt({
    chat: input.chat,
    role: input.role,
    userMessage: input.userMessage,
    roles: input.roles,
    unsyncedContext,
    reference: input.reference,
    includePersona: includesPersona,
    responseInstruction,
    language: input.store.settings.language,
  })
  const stickerPack = resolveRoleStickerPack(input.role, input.store.settings.defaultChatSite)
  const canPiggybackStickerIntro = Boolean(input.userMessage.content.trim()) && userAttachmentIds.length === 0
  const includeStickerInstructions = Boolean(
    stickerPack &&
    canPiggybackStickerIntro &&
    !rolePromptAlreadyHasStickerRule(input.role) &&
    prepareStickerInstructions(input.role, stickerPack, roleHistoryCount, replyAttemptId),
  )

  return {
    includesPersona,
    roleHistoryCount,
    replyAttemptId,
    delivery: {
      roleId: input.role.id,
      chatSite: input.role.chatSite ?? input.store.settings.defaultChatSite,
      tabId: binding.tabId,
      frameId: binding.frameId,
      ...(attachmentIds?.length && { attachmentIds }),
      ...(attachmentRefs?.length && { attachmentRefs }),
      documentId: binding.documentId,
      message: {
        type: 'TEAM_SEND_PROMPT',
        chatId: input.chat.id,
        roleId: input.role.id,
        messageId: input.userMessage.id,
        replyAttemptId,
        content: includeStickerInstructions && stickerPack ? content + '\n\n' + stickerPack.instruction : content,
        includesPersona,
      },
    },
  }
}

function prepareStickerInstructions(role: GroupRole, pack: RoleStickerPack, historyCount: number, attemptId: string): boolean {
  const conversationId = role.geminiConversationId
  // Active Qiqi conversations from the previous version already received the instructions;
  // Nainai conversations receive the one-time intro once per conversationId (0 tail on all subsequent turns).
  const state = role.qiqiStickerInstructions ??= {
    sentConversationIds: pack.id === 'qiqi' && conversationId && historyCount > 0 ? [conversationId] : [],
  }
  if (conversationId ? state.sentConversationIds.includes(conversationId) : state.pending?.confirmed) return false
  state.pending = { attemptId, conversationId }
  return true
}

export function acknowledgeStickerInstructions(role: GroupRole, attemptId?: string): void {
  const pending = role.qiqiStickerInstructions?.pending
  if (!pending || pending.attemptId !== attemptId) return
  pending.confirmed = true
  rememberStickerInstructionConversation(role)
}

export function rememberStickerInstructionConversation(role: GroupRole): void {
  const state = role.qiqiStickerInstructions
  const pending = state?.pending
  const conversationId = pending?.conversationId ?? role.geminiConversationId
  if (!state || !pending?.confirmed || !conversationId) return
  if (!state.sentConversationIds.includes(conversationId)) state.sentConversationIds.push(conversationId)
  delete state.pending
}

export function isExternalModelRole(role: GroupRole): boolean {
  return role.modelSource === 'external'
}

export function getExternalModelForRole(store: OpenTeamStore, role: GroupRole): ExternalModelConfig | undefined {
  if (!isExternalModelRole(role) || !role.externalModelId) return undefined
  return store.settings.externalModelsById[role.externalModelId]
}

export function requireExternalModelForRole(store: OpenTeamStore, role: GroupRole): ExternalModelConfig {
  const model = getExternalModelForRole(store, role)
  if (!model) throw new Error(`找不到外部模型：${role.externalModelId ?? role.name}`)
  return model
}

function applyExternalMemoryPatch(store: OpenTeamStore, patch: ExternalMemoryPatch, timestamp: number): void {
  if (patch.scope === 'chat') {
    store.externalChatMemoriesById ??= {}
    store.externalChatMemoriesById[patch.id] = {
      chatId: patch.id,
      summary: patch.summary,
      summarizedThroughSeq: patch.summarizedThroughSeq,
      updatedAt: timestamp,
    }
    return
  }

  store.externalRoleMemoriesById ??= {}
  store.externalRoleMemoriesById[patch.id] = {
    roleId: patch.id,
    summary: patch.summary,
    summarizedThroughSeq: patch.summarizedThroughSeq,
    updatedAt: timestamp,
  }
}

function shouldIncludePersonaForPrompt(role: GroupRole, roleHistoryCount: number): boolean {
  return !roleUsesChatGptGptsPersona(role) && roleHistoryCount === 0
}

function countLocalRoleHistory(messages: GroupMessage[], role: GroupRole, currentMessageId: string): number {
  return messages.filter(message => message.id !== currentMessageId && isRoleHistoryMessage(message, role.id)).length
}

function isRoleHistoryMessage(message: GroupMessage, roleId: string): boolean {
  if (message.type !== 'user' || !Array.isArray(message.targetRoleIds) || !message.targetRoleIds.includes(roleId)) return false
  const deliveryStatus = message.deliveryStatus?.[roleId]
  return deliveryStatus === 'sent' || deliveryStatus === 'received'
}

function responseInstructionForMessage(message: GroupMessage, language: OpenTeamStore['settings']['language']): string | undefined {
  return message.orchestrationKind === 'review'
    ? buildOrchestrationReviewResponseInstruction(language)
    : undefined
}
