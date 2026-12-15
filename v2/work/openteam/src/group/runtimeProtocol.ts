import type { ChatSite, GroupRole, OpenTeamStore, ReplyImageSource, RoleSiteHealthStatus, RoleStatus, SiteBinding } from './types'
import type { PromptImage } from '../shared/promptImages'

export type RuntimeRoleStatus =
  | 'opening'
  | 'online'
  | 'sending'
  | 'generating'
  | 'stopped'
  | 'idle'
  | 'offline'
  | 'error'

export type SiteStatus = RoleSiteHealthStatus

export type SendPromptMessage = {
  type: 'TEAM_SEND_PROMPT'
  chatId: string
  roleId: string
  messageId: string
  replyAttemptId?: string
  content: string
  images?: PromptImage[]
  autoSend?: boolean
  includesPersona?: boolean
  isRetry?: boolean
  manualRetry?: boolean
}

export type StopGenerationMessage = {
  type: 'TEAM_STOP_GENERATION'
  chatId: string
  roleId: string
  messageId?: string
  replyAttemptId?: string
}

export type ResyncReplyMessage = {
  type: 'TEAM_RESYNC_REPLY'
  chatId: string
  roleId: string
  messageId: string
  currentContent?: string
  sourceMessageId?: string
  geminiRelay?: { prompt: string; conversationId: string }
}

export type AssignRoleMessage = {
  type: 'TEAM_ASSIGN_ROLE'
  chatId: string
  roleId: string
  hostTabId: number
  siteBinding?: SiteBinding
  storedReplies?: string[]
}

export type BackgroundToRoleMessage = AssignRoleMessage | SendPromptMessage | StopGenerationMessage | ResyncReplyMessage

export type RoleToBackgroundMessage =
  | { type: 'TEAM_ROLE_READY'; chatId: string; roleId: string; hostTabId: number; siteId: string; ready: boolean; documentId?: string; conversationId?: string; conversationUrl?: string }
  | { type: 'TEAM_FRAME_ROLE_READY'; chatId?: string; roleId: string; hostTabId?: number; conversationId: string; conversationUrl?: string }
  | { type: 'TEAM_ROLE_CONVERSATION_UPDATED'; chatId: string; roleId: string; conversationId?: string; conversationUrl?: string }
  | { type: 'TEAM_SEND_ACK'; chatId: string; roleId: string; messageId: string; replyAttemptId?: string }
  | { type: 'TEAM_ROLE_ERROR'; chatId: string; roleId: string; messageId?: string; reason: string; replyAttemptId?: string; detail?: string }
  | { type: 'TEAM_ROLE_STATUS'; status: RuntimeRoleStatus; chatId?: string; roleId?: string; messageId?: string; replyAttemptId?: string; error?: string }
  | {
      type: 'TEAM_ROLE_REPLY_RESYNC'
      chatId?: string
      roleId?: string
      messageId: string
      content: string
      contentFormat?: 'markdown'
      images?: ReplyImageSource[]
      conversationId?: string
      conversationUrl?: string
    }
  | {
      type: 'TEAM_ROLE_REPLY' | 'TEAM_REPLY_RECEIVED'
      chatId?: string
      roleId?: string
      messageId?: string
      replyAttemptId?: string
      content: string
      contentFormat?: 'markdown'
      images?: ReplyImageSource[]
      conversationId?: string
      conversationUrl?: string
    }
  | { type: 'TEAM_SITE_STATUS_UPDATE'; siteId: string; status: SiteStatus; detail?: string }

export interface FrameRoleReadyResponse {
  ok: boolean
  documentId?: string
  role?: Pick<GroupRole, 'id' | 'name' | 'chatId'>
  store?: OpenTeamStore
  replyHistory?: string[]
  error?: string
}

export function mapRuntimeRoleStatus(value: unknown): RoleStatus | undefined {
  switch (value) {
    case 'opening':
    case 'offline':
      return 'loading'
    case 'sending':
    case 'generating':
      return 'thinking'
    case 'stopped':
      return 'stopped'
    case 'online':
    case 'idle':
      return 'ready'
    case 'error':
      return 'error'
    default:
      return undefined
  }
}

export function isRuntimeChatSite(value: unknown): value is ChatSite {
  return value === 'gemini' || value === 'chatgpt' || value === 'claude' || value === 'deepseek' || value === 'grok'
}
