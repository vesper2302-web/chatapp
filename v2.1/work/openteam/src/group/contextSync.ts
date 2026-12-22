import { normalizeLanguage } from '../shared/i18n'
import type { GroupChat, GroupMessage, GroupRole, OpenTeamLanguage } from './types'

export interface UnsyncedContextResult {
  messages: GroupMessage[]
  contextText: string
  omittedEarlyContext: boolean
  latestSeq: number
}

function countReadyImages(message: GroupMessage): number {
  return message.attachments?.filter(attachment => attachment.status === 'ready').length ?? 0
}

function hasReadyLocalSticker(message: GroupMessage): boolean {
  return Boolean(message.attachments?.some(attachment => attachment.status === 'ready' && attachment.source === 'local-sticker'))
}

export function formatMessageTextWithImages(message: GroupMessage, languageInput?: OpenTeamLanguage): string {
  const text = message.content.trim()
  const readyImages = message.attachments?.filter(attachment => attachment.status === 'ready') ?? []
  const stickerNotes = readyImages.filter(attachment => attachment.source === 'local-sticker')
    .map(attachment => `[发来表情：${attachment.alt || '表情包'}]`)
  const imageCount = readyImages.length - stickerNotes.length
  if (!imageCount) return [text, ...stickerNotes].filter(Boolean).join('\n') || message.content
  const isEn = normalizeLanguage(languageInput) === 'en'
  const marker = isEn
    ? (imageCount === 1 ? '[Sent 1 image]' : `[Sent ${imageCount} images]`)
    : `[发来 ${imageCount} 张图片]`
  return [text, marker, ...stickerNotes].filter(Boolean).join('\n')
}

export function getUnsyncedMessagesForRole(
  chat: GroupChat,
  role: GroupRole,
  messages: GroupMessage[],
  userMessage: GroupMessage,
): GroupMessage[] {
  const messageById = new Map(messages.map(message => [message.id, message]))

  const filtered = chat.messageIds
    .map(messageId => messageById.get(messageId))
    .filter((message): message is GroupMessage => Boolean(message))
    .filter(message => message.seq > role.contextCursor && message.id !== userMessage.id && message.roleId !== role.id)
    .filter(message => role.promptMode === 'relay'
      ? (message.type === 'assistant' && message.status === 'received')
        || (message.type === 'user' && message.status !== 'error' && message.deliveryStatus?.[role.id] !== 'sent' && message.deliveryStatus?.[role.id] !== 'received')
      : isMessageVisibleToRole(message, role.id))
    .filter(message =>
      Boolean(message.content.trim()) ||
      hasReadyLocalSticker(message) ||
      (role.promptMode === 'relay' && countReadyImages(message) > 0))
  return role.promptMode === 'relay' ? filtered.sort((a, b) => a.seq - b.seq).slice(-6) : filtered
}

export function buildUnsyncedContext(
  chat: GroupChat,
  role: GroupRole,
  messages: GroupMessage[],
  userMessage: GroupMessage,
  maxContextChars = 6000,
  languageInput?: OpenTeamLanguage,
  roles: GroupRole[] = [],
): UnsyncedContextResult {
  const unsyncedMessages = getUnsyncedMessagesForRole(chat, role, messages, userMessage)
  const formatted = unsyncedMessages.map(message => role.promptMode === 'relay'
    ? formatRelaySpeech(message, roles, formatMessageTextWithImages(message, languageInput), message.type === 'user' ? '我' : '成员')
    : formatContextMessage(message, languageInput)).join('\n\n')
  if (role.promptMode === 'relay') return { messages: unsyncedMessages, contextText: formatted, omittedEarlyContext: false, latestSeq: getLatestMessageSeq(chat, messages) }
  const truncated = truncateLatest(formatted, maxContextChars)

  return {
    messages: unsyncedMessages,
    contextText: truncated.text,
    omittedEarlyContext: truncated.omitted,
    latestSeq: getLatestMessageSeq(chat, messages),
  }
}

export function formatRelaySpeech(
  speaker: { roleId?: string; roleName?: string },
  roles: GroupRole[],
  content: string,
  fallback: string,
): string {
  const name = roles.find(role => role.id === speaker.roleId)?.name || speaker.roleName || fallback
  return `${name}：${content}`
}

export function getLatestMessageSeq(chat: GroupChat, messages: GroupMessage[]): number {
  const messageById = new Map(messages.map(message => [message.id, message]))
  return chat.messageIds.reduce((latest, messageId) => {
    const message = messageById.get(messageId)
    return message ? Math.max(latest, message.seq) : latest
  }, 0)
}

export function getContextCursorAfterAck(chat: GroupChat, messages?: GroupMessage[]): number {
  return messages ? getLatestMessageSeq(chat, messages) : chat.nextMessageSeq - 1
}

export function formatContextMessage(message: GroupMessage, languageInput?: OpenTeamLanguage): string {
  const language = normalizeLanguage(languageInput)
  const speaker = message.type === 'assistant'
    ? message.roleName ?? (language === 'en' ? 'Person' : '人员')
    : message.type === 'user'
      ? (language === 'en' ? 'User' : '用户')
      : (language === 'en' ? 'System' : '系统')
  return `${speaker}${language === 'en' ? ': ' : '：'}${formatMessageTextWithImages(message, languageInput)}`
}

function isMessageVisibleToRole(message: GroupMessage, roleId: string): boolean {
  if (message.type !== 'user') return true
  if (!message.targetRoleIds?.length) return true
  return message.targetRoleIds.includes(roleId)
}

function truncateLatest(text: string, maxChars: number): { text: string; omitted: boolean } {
  if (maxChars <= 0) return { text: '', omitted: text.length > 0 }
  if (text.length <= maxChars) return { text, omitted: false }
  return { text: text.slice(text.length - maxChars).trimStart(), omitted: true }
}
