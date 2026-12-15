import type { ChatSite, GroupRole } from '../group/types'
import {
  ROLE_STICKER_PACKS,
  parseRoleStickerReply,
  qiqiStickerInstruction,
  resolveRoleStickerPack,
} from './roleStickers'

export { qiqiStickerInstruction }

export function isQiqiStickerRole(role: Pick<GroupRole, 'name' | 'chatSite' | 'modelSource'>, defaultSite: ChatSite): boolean {
  return resolveRoleStickerPack(role, defaultSite)?.id === 'qiqi'
}

export function isRoleStickerSupported(role: Pick<GroupRole, 'name' | 'chatSite' | 'modelSource'>, defaultSite: ChatSite): boolean {
  return Boolean(resolveRoleStickerPack(role, defaultSite))
}

export function resetQiqiStickerInstructions(role: GroupRole): void {
  if (role.qiqiStickerInstructions) {
    delete role.qiqiStickerInstructions.pending
  } else if (isQiqiStickerRole(role, 'chatgpt')) {
    const oldConversationId = role.geminiConversationId
    role.qiqiStickerInstructions = { sentConversationIds: oldConversationId && role.contextCursor > 0 ? [oldConversationId] : [] }
  }
}

export function parseQiqiStickerReply(reply: string) {
  return parseRoleStickerReply(reply, ROLE_STICKER_PACKS.qiqi)
}
