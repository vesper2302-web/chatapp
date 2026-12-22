import type { SiteStatus } from '../../group/runtimeProtocol'
import type { ReplyImageSource } from '../../group/types'
import type { PromptImage } from '../../shared/promptImages'

export interface SiteStatusInfo {
  status: SiteStatus
  detail?: string
  timestamp: number
}

export interface ConversationSnapshot {
  conversationId?: string
  conversationUrl?: string
}

export interface ChatSiteAdapter {
  readonly id: string
  getConversationSnapshot(): ConversationSnapshot
  getConversationId(): string
  getResponseContainers(): Element[]
  getResponseContainerId?(element: Element): string | undefined
  getAllAssistantReplies(): string[]
  readResponseText(node: Node): string
  readResponseImages?(node: Node): ReplyImageSource[]
  readResponseTextFromCopy?(node: Node): Promise<string | undefined>
  readResponseMarkdown?(node: Node): string
  findResponseContainer(element: Element | null): Element | null
  isGenerating(): boolean
  hasComposer?(): boolean
  checkStatus?(): SiteStatusInfo
  stopGenerating(): Promise<boolean>
  fillAndSend(content: string, autoSend?: boolean, images?: PromptImage[]): Promise<void>
  collectPromptDiagnostics(): Record<string, unknown>
  collectReplyDiagnostics?(): string
}
