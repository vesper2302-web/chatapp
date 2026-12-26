import { OPENTEAM_CONTROL_CAPABILITIES, OPENTEAM_CONTROL_MAX_BYTES, controlFailure, controlSuccess, isRecord, type ControlHttpCommand, type ControlHttpResult } from '../shared/localControlProtocol'
import { recentDeliveryTrace } from './deliveryTrace'
import type { ImageAttachmentRepository } from '../shared/imageAttachmentRepository'
import { encodeImageBlob } from '../shared/promptImages'
import type { GroupChat, GroupMessage, GroupRole, OpenTeamStore, RoomMode, RuntimeFrameBinding } from '../group/types'
import type { RuntimeMessage } from './runtimeClient'

export interface ControlActionExecutorDependencies {
  loadStore(): Promise<OpenTeamStore>
  imageAttachmentRepository?: Pick<ImageAttachmentRepository, 'get'>
  routeRuntimeMessage(message: RuntimeMessage): Promise<unknown>
  runtimeFrames: {
    list(): RuntimeFrameBinding[]
  }
  syncTabBridge(chatId?: string): Promise<void> | void
  waitFor(ms: number): Promise<void>
  now(): number
}

export interface TaskReadResult {
  chatId: string
  messageId: string
  status: GroupMessage['status']
  targetRoleIds: string[]
  pendingRoleIds: string[]
  receivedRoleIds: string[]
  errorRoleIds: string[]
  replies: Array<{
    messageId: string
    roleId: string
    roleName: string
    content: string
    status: GroupMessage['status']
    conversationUrl?: string
  }>
}

type RuntimeResponse = { ok?: boolean; error?: string; [key: string]: unknown }

const DEFAULT_WAIT_TIMEOUT_MS = 300_000
const WAIT_POLL_INTERVAL_MS = 500

export function createControlActionExecutor(deps: ControlActionExecutorDependencies): (command: ControlHttpCommand) => Promise<ControlHttpResult> {
  return async command => {
    try {
      const store = await deps.loadStore()
      if (!store.settings.agentControlEnabled) {
        return controlFailure(command.id, 'control_disabled', 'OpenTeam 尚未启用本机智能体控制。', {
          hint: '请在 OpenTeam 页面设置里开启“本机智能体控制”。',
          recoverable: true,
        })
      }

      const data = await executeEnabledCommand(command, store, deps)
      return controlSuccess(command.id, data)
    } catch (error) {
      const code = errorCode(error)
      return controlFailure(command.id, code, error instanceof Error ? error.message : String(error), {
        recoverable: code === 'internal_error',
      })
    }
  }
}

async function executeEnabledCommand(command: ControlHttpCommand, initialStore: OpenTeamStore, deps: ControlActionExecutorDependencies): Promise<unknown> {
  switch (command.action) {
    case 'store.get':
      return { store: initialStore, bindings: deps.runtimeFrames.list(), capabilities: OPENTEAM_CONTROL_CAPABILITIES,
        ...(isRecord(command.payload) && command.payload.diagnostics === true ? { trace: recentDeliveryTrace() } : {}) }
    case 'chat.list':
      return { chats: initialStore.chatOrder.map(chatId => chatSummary(initialStore.chatsById[chatId], initialStore)).filter(Boolean) }
    case 'chat.get':
      return chatDetails(initialStore, requirePayloadString(command.payload, 'chatId'))
    case 'chat.create':
      return createChat(command.payload, deps)
    case 'chat.update': {
      const input = requireRecord(command.payload, 'invalid_request')
      const chatId = requireString(input.chatId, 'invalid_request')
      const name = requireString(input.name, 'invalid_request')
      const { chat } = await routeOk(deps, { type: 'GROUP_CHAT_UPDATE', chatId, patch: { name } })
      if (!isRecord(chat) || chat.id !== chatId || typeof chat.name !== 'string') throw new Error('群聊更新返回格式无效')
      return { id: chat.id, name: chat.name }
    }
    case 'chat.activate':
      return activateChat(command.payload, deps)
    case 'chat.clear': {
      const input = requireRecord(command.payload, 'invalid_request')
      const chatId = requirePayloadString(input, 'chatId')
      if (input.resetPages !== undefined && typeof input.resetPages !== 'boolean') throw new Error('invalid_request')
      await routeOk(deps, { type: 'GROUP_CHAT_CLEAR_MESSAGES', chatId, resetPages: input.resetPages === true })
      return { ok: true, chatId }
    }
    case 'role.newChat': {
      const chatId = requirePayloadString(command.payload, 'chatId')
      const roleId = requirePayloadString(command.payload, 'roleId')
      const { role } = await routeOk(deps, { type: 'GROUP_ROLE_NEW_CHAT', chatId, roleId })
      return { role }
    }
    case 'message.resync':
    case 'role.retry': {
      const input = requireRecord(command.payload, 'invalid_request')
      const chatId = requireString(input.chatId, 'invalid_request')
      const roleId = requireString(input.roleId, 'invalid_request')
      if (command.action === 'message.resync') {
        const messageId = requireString(input.messageId, 'invalid_request')
        const { message } = await routeOk(deps, { type: 'GROUP_MESSAGE_RESYNC_REPLY', chatId, roleId, messageId })
        if (!isRecord(message) || message.status !== 'received' ||
          (message.id !== messageId && !(message.type === 'assistant' && message.sourceMessageId === messageId &&
            message.roleId === roleId && message.chatId === chatId))) throw new Error('当前页面没有可同步的回复内容')
        return { message }
      }
      const messageId = input.messageId === undefined ? undefined : requireString(input.messageId, 'invalid_request')
      const result = await routeOk(deps, { type: 'GROUP_ROLE_RETRY_REPLY', chatId, roleId, ...(messageId && { messageId }) })
      return { messageId: result.messageId }
    }
    case 'attachment.get':
      return getAttachment(command.payload, initialStore, deps)
    case 'chat.initialize':
      return initializeChat(command.payload, deps)
    case 'roles.batchAdd':
      return batchAddRoles(command.payload, deps)
    case 'role.update': {
      const input = requireRecord(command.payload, 'invalid_request')
      const chatId = requirePayloadString(input, 'chatId')
      const response = await routeOk(deps, {
        type: 'GROUP_ROLE_UPDATE', chatId,
        roleId: requirePayloadString(input, 'roleId'),
        patch: {
          ...(typeof input.name === 'string' && input.name.trim() ? { name: input.name.trim() } : {}),
          siteBinding: input.siteBinding,
          promptMode: input.promptMode,
        },
      })
      await deps.syncTabBridge(chatId)
      return { role: response.role }
    }
    case 'task.advance': {
      const input = requireRecord(command.payload, 'invalid_request')
      return routeOk(deps, { ...input, type: 'GROUP_CLIENT_DELIVERY_ADVANCE' })
    }
    case 'task.post':
      return postTask(command.payload, initialStore, deps)
    case 'task.read':
      return readTaskResult(initialStore, requirePayloadString(command.payload, 'chatId'), requirePayloadString(command.payload, 'messageId'))
    case 'task.wait':
      return waitForTask(command.payload, deps)
    case 'run.createAndPost':
      return createAndPost(command.payload, initialStore, deps)
    default:
      throw new Error(`不支持的控制命令：${command.action}`)
  }
}

async function getAttachment(payload: unknown, store: OpenTeamStore, deps: ControlActionExecutorDependencies): Promise<unknown> {
  const chatId = requirePayloadString(payload, 'chatId')
  const attachmentId = requirePayloadString(payload, 'attachmentId')
  const chat = Object.prototype.hasOwnProperty.call(store.chatsById, chatId) ? store.chatsById[chatId] : undefined
  const messageId = chat?.messageIds.find(id => {
    const message = store.messagesById[id]
    return message?.chatId === chatId && message.attachments?.some(item => item.id === attachmentId && item.status === 'ready')
  })
  if (!messageId) throw new Error('attachment_not_found')
  const record = await deps.imageAttachmentRepository?.get(attachmentId)
  if (!record || record.chatId !== chatId || record.messageId !== messageId) throw new Error('attachment_not_found')

  const input = requireRecord(payload, 'invalid_request')
  const offset = input.offset ?? 0
  const length = input.length ?? record.blob.size
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > record.blob.size ||
      typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) throw new Error('invalid_request')
  const blob = record.blob.slice(offset, offset + length)
  if (Math.ceil(blob.size / 3) * 4 > OPENTEAM_CONTROL_MAX_BYTES - 64 * 1024) throw new Error('attachment_too_large')
  return { id: record.id, mimeType: record.mimeType, fileName: record.fileName, size: record.blob.size, dataBase64: await encodeImageBlob(blob) }
}

async function createChat(payload: unknown, deps: ControlActionExecutorDependencies): Promise<unknown> {
  const input = requireRecord(payload, '缺少群聊参数')
  const response = await routeOk(deps, {
    type: 'GROUP_CHAT_CREATE',
    name: readString(input.name) ?? '新群聊',
    description: readString(input.description),
    mode: readRoomMode(input.mode),
  })
  return {
    chat: response.chat,
    store: response.store,
  }
}

async function activateChat(payload: unknown, deps: ControlActionExecutorDependencies): Promise<unknown> {
  const chatId = requirePayloadString(payload, 'chatId')
  const response = await routeOk(deps, { type: 'GROUP_CHAT_SWITCH', chatId })
  await deps.syncTabBridge(chatId)
  return { chatId, store: response.store }
}

async function initializeChat(payload: unknown, deps: ControlActionExecutorDependencies): Promise<unknown> {
  const input = requireRecord(payload, '缺少初始化参数')
  const chatId = requireString(input.chatId, '缺少群聊 ID')
  const waitForReady = input.waitForReady !== false
  const timeoutMs = readPositiveNumber(input.timeoutMs) ?? 120_000
  await activateChat({ chatId }, deps)
  if (!waitForReady) return { chatId, readyRoleIds: [], pendingRoleIds: [], failedRoleIds: [], timedOut: false }
  return waitForReadyRoles(chatId, timeoutMs, deps)
}

async function batchAddRoles(payload: unknown, deps: ControlActionExecutorDependencies): Promise<unknown> {
  const input = requireRecord(payload, '缺少人员参数')
  const chatId = requireString(input.chatId, '缺少群聊 ID')
  const response = await routeOk(deps, {
    type: 'GROUP_ROLES_CREATE_BATCH',
    chatId,
    items: Array.isArray(input.items) ? input.items : [],
  })
  await deps.syncTabBridge(chatId)
  return response
}

async function postTask(payload: unknown, store: OpenTeamStore, deps: ControlActionExecutorDependencies): Promise<unknown> {
  const input = requireRecord(payload, '缺少任务参数')
  const chatId = requireString(input.chatId, '缺少群聊 ID')
  if (input.targetRoleIds !== undefined || input.clientMessageId !== undefined) {
    const response = await routeOk(deps, { ...input, type: 'GROUP_MESSAGE_SEND', chatId, raw: input.content })
    if (Array.isArray(input.targetRoleIds) && input.targetRoleIds.some(roleId =>
      typeof roleId === 'string' && store.rolesById[roleId]?.modelSource !== 'external' &&
      !deps.runtimeFrames.list().some(binding => binding.chatId === chatId && binding.roleId === roleId && binding.ready))) {
      void Promise.resolve().then(() => deps.syncTabBridge(chatId)).catch(() => undefined)
    }
    return { message: response.message }
  }
  const content = requireString(input.content, '任务内容不能为空')
  const target = input.target ?? 'all'
  const response = await routeOk(deps, {
    type: 'GROUP_MESSAGE_SEND',
    chatId,
    raw: buildTaskRaw(store, chatId, target, content),
    reference: input.reference,
  })
  return {
    message: response.message,
    deliveries: response.deliveries,
  }
}

async function waitForTask(payload: unknown, deps: ControlActionExecutorDependencies): Promise<TaskReadResult & { timedOut: boolean }> {
  const input = requireRecord(payload, '缺少等待任务参数')
  const chatId = requireString(input.chatId, '缺少群聊 ID')
  const messageId = requireString(input.messageId, '缺少消息 ID')
  const timeoutMs = readPositiveNumber(input.timeoutMs) ?? DEFAULT_WAIT_TIMEOUT_MS
  const start = deps.now()

  while (deps.now() - start <= timeoutMs) {
    const store = await deps.loadStore()
    const result = readTaskResult(store, chatId, messageId)
    if (result.pendingRoleIds.length === 0) return { ...result, timedOut: false }
    await deps.waitFor(WAIT_POLL_INTERVAL_MS)
  }

  return { ...readTaskResult(await deps.loadStore(), chatId, messageId), timedOut: true }
}

async function createAndPost(payload: unknown, initialStore: OpenTeamStore, deps: ControlActionExecutorDependencies): Promise<unknown> {
  const input = requireRecord(payload, '缺少一键运行参数')
  const chatInput = requireRecord(input.chat, '缺少群聊参数')
  const taskInput = requireRecord(input.task, '缺少任务参数')
  const options = isRecord(input.options) ? input.options : {}
  const chat = await resolveRunChat(chatInput, initialStore, deps)
  const rolesInput = Array.isArray(input.roles) ? input.roles : []

  let roles: GroupRole[] = chat.roleIds.map(roleId => initialStore.rolesById[roleId]).filter((role): role is GroupRole => Boolean(role))
  if (rolesInput.length > 0) {
    const roleResponse = await routeOk(deps, { type: 'GROUP_ROLES_CREATE_BATCH', chatId: chat.id, items: rolesInput })
    roles = Array.isArray(roleResponse.roles) ? roleResponse.roles as GroupRole[] : roles
  }

  if (options.activateChat !== false) {
    await routeOk(deps, { type: 'GROUP_CHAT_SWITCH', chatId: chat.id })
  }
  await deps.syncTabBridge(chat.id)

  const latestStore = await deps.loadStore()
  const postResponse = await postTask({
    chatId: chat.id,
    target: taskInput.target ?? 'all',
    content: requireString(taskInput.content, '任务内容不能为空'),
    reference: taskInput.reference,
  }, latestStore, deps) as { message?: GroupMessage }
  const message = requireMessage(postResponse.message)
  const waitForReplies = options.waitForReplies === true
  const readResult = waitForReplies
    ? await waitForTask({ chatId: chat.id, messageId: message.id, timeoutMs: readPositiveNumber(options.timeoutMs) }, deps)
    : readTaskResult(await deps.loadStore(), chat.id, message.id)

  return {
    chat: chatSummary(chat, await deps.loadStore()),
    roles: roles.map(roleSummary),
    taskMessage: {
      id: message.id,
      content: message.content,
      status: message.status,
    },
    replies: readResult.replies,
    warnings: 'timedOut' in readResult && readResult.timedOut ? ['任务等待超时，返回部分回复。'] : undefined,
  }
}

async function resolveRunChat(chatInput: Record<string, unknown>, store: OpenTeamStore, deps: ControlActionExecutorDependencies): Promise<GroupChat> {
  const reuse = isRecord(chatInput.reuse) ? chatInput.reuse : undefined
  const strategy = readString(reuse?.strategy) ?? 'none'
  if (strategy === 'by-id') {
    const chat = store.chatsById[requireString(reuse?.chatId, '缺少复用群聊 ID')]
    if (!chat) throw new Error('找不到要复用的群聊')
    return chat
  }
  if (strategy === 'by-name') {
    const name = requireString(chatInput.name, '群聊名称不能为空')
    const chat = store.chatOrder.map(chatId => store.chatsById[chatId]).find(item => item?.name === name)
    if (chat) return chat
  }

  const response = await routeOk(deps, {
    type: 'GROUP_CHAT_CREATE',
    name: readString(chatInput.name) ?? '智能体任务群聊',
    description: readString(chatInput.description),
    mode: readRoomMode(chatInput.mode),
  })
  return requireChat(response.chat)
}

export function readTaskResult(store: OpenTeamStore, chatId: string, messageId: string): TaskReadResult {
  const chat = store.chatsById[chatId]
  if (!chat) throw new Error(`找不到群聊：${chatId}`)
  const taskMessage = store.messagesById[messageId]
  if (!taskMessage || taskMessage.chatId !== chat.id || taskMessage.type !== 'user') throw new Error(`找不到任务消息：${messageId}`)

  const targetRoleIds = taskMessage.targetRoleIds?.length ? taskMessage.targetRoleIds : [...chat.roleIds]
  const explicitReplies = chat.messageIds
    .map(id => store.messagesById[id])
    .filter((message): message is GroupMessage => Boolean(message && message.type === 'assistant' && message.sourceMessageId === taskMessage.id && Boolean(message.roleId)))
  const replies = explicitReplies.length > 0 ? explicitReplies : inferRepliesAfterTask(store, chat, taskMessage, targetRoleIds)
  const statusByRole = taskMessage.deliveryStatus ?? {}

  return {
    chatId: chat.id,
    messageId: taskMessage.id,
    status: taskMessage.status,
    targetRoleIds,
    pendingRoleIds: targetRoleIds.filter(roleId => statusByRole[roleId] === 'pending' || statusByRole[roleId] === 'sent'),
    receivedRoleIds: targetRoleIds.filter(roleId => statusByRole[roleId] === 'received'),
    errorRoleIds: targetRoleIds.filter(roleId => statusByRole[roleId] === 'error'),
    replies: replies.map(reply => {
      const role = reply.roleId ? store.rolesById[reply.roleId] : undefined
      return {
        messageId: reply.id,
        roleId: reply.roleId ?? '',
        roleName: reply.roleName ?? role?.name ?? '未知人员',
        content: reply.content,
        status: reply.status,
        conversationUrl: role?.geminiConversationUrl,
      }
    }),
  }
}

function inferRepliesAfterTask(store: OpenTeamStore, chat: GroupChat, taskMessage: GroupMessage, targetRoleIds: string[]): GroupMessage[] {
  const taskIndex = chat.messageIds.indexOf(taskMessage.id)
  if (taskIndex < 0) return []
  const targetSet = new Set(targetRoleIds)
  const replies: GroupMessage[] = []
  for (let index = taskIndex + 1; index < chat.messageIds.length; index += 1) {
    const message = store.messagesById[chat.messageIds[index]]
    if (!message) continue
    if (message.type === 'user') break
    if (message.type === 'assistant' && message.roleId && targetSet.has(message.roleId)) replies.push(message)
  }
  return replies
}

function buildTaskRaw(store: OpenTeamStore, chatId: string, target: unknown, content: string): string {
  if (target === 'all') return `@所有人 ${content}`
  if (isRecord(target) && Array.isArray(target.roleNames)) return `${target.roleNames.map(name => `@${String(name)}`).join(' ')} ${content}`
  if (isRecord(target) && Array.isArray(target.roleIds)) {
    const names = target.roleIds
      .map(roleId => store.rolesById[String(roleId)])
      .filter((role): role is GroupRole => Boolean(role && role.chatId === chatId))
      .map(role => `@${role.name}`)
    if (names.length === 0) throw new Error('没有找到可发送的目标人员')
    return `${names.join(' ')} ${content}`
  }
  throw new Error('不支持的任务目标')
}

async function waitForReadyRoles(chatId: string, timeoutMs: number, deps: ControlActionExecutorDependencies): Promise<{
  chatId: string
  readyRoleIds: string[]
  pendingRoleIds: string[]
  failedRoleIds: string[]
  timedOut: boolean
}> {
  const start = deps.now()
  while (deps.now() - start <= timeoutMs) {
    const store = await deps.loadStore()
    const chat = store.chatsById[chatId]
    if (!chat) throw new Error(`找不到群聊：${chatId}`)
    const roles = chat.roleIds.map(roleId => store.rolesById[roleId]).filter((role): role is GroupRole => Boolean(role))
    const siteRoles = roles.filter(role => role.modelSource !== 'external')
    const bindings = deps.runtimeFrames.list()
    const readyRoleIds = siteRoles.filter(role => bindings.some(binding => binding.chatId === chat.id && binding.roleId === role.id && binding.ready)).map(role => role.id)
    const failedRoleIds = siteRoles.filter(role => role.status === 'error').map(role => role.id)
    const pendingRoleIds = siteRoles.map(role => role.id).filter(roleId => !readyRoleIds.includes(roleId) && !failedRoleIds.includes(roleId))
    if (pendingRoleIds.length === 0) return { chatId, readyRoleIds, pendingRoleIds, failedRoleIds, timedOut: false }
    await deps.waitFor(WAIT_POLL_INTERVAL_MS)
  }
  const store = await deps.loadStore()
  const chat = store.chatsById[chatId]
  const bindings = deps.runtimeFrames.list()
  const roleIds = chat?.roleIds ?? []
  const readyRoleIds = roleIds.filter(roleId => bindings.some(binding => binding.chatId === chatId && binding.roleId === roleId && binding.ready))
  return {
    chatId,
    readyRoleIds,
    pendingRoleIds: roleIds.filter(roleId => !readyRoleIds.includes(roleId)),
    failedRoleIds: roleIds.filter(roleId => store.rolesById[roleId]?.status === 'error'),
    timedOut: true,
  }
}

async function routeOk(deps: ControlActionExecutorDependencies, message: RuntimeMessage): Promise<RuntimeResponse> {
  const response = await deps.routeRuntimeMessage(message) as RuntimeResponse
  if (response?.ok === false) throw new Error(response.error || `${message.type} 执行失败`)
  return response
}

function chatSummary(chat: GroupChat | undefined, store: OpenTeamStore): unknown {
  if (!chat) return undefined
  return {
    id: chat.id,
    name: chat.name,
    description: chat.description,
    mode: chat.mode,
    status: chat.status,
    roleCount: chat.roleIds.length,
    messageCount: chat.messageIds.length,
    current: store.currentChatId === chat.id,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
  }
}

function chatDetails(store: OpenTeamStore, chatId: string): unknown {
  const chat = store.chatsById[chatId]
  if (!chat) throw new Error(`找不到群聊：${chatId}`)
  return {
    chat: chatSummary(chat, store),
    roles: chat.roleIds.map(roleId => store.rolesById[roleId]).filter((role): role is GroupRole => Boolean(role)).map(roleSummary),
    messages: chat.messageIds.map(messageId => store.messagesById[messageId]).filter(Boolean),
  }
}

function roleSummary(role: GroupRole): unknown {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    chatSite: role.chatSite,
    modelSource: role.modelSource,
    status: role.status,
    conversationUrl: role.geminiConversationUrl,
  }
}

function requirePayloadString(payload: unknown, key: string): string {
  return requireString(requireRecord(payload, '缺少命令参数')[key], `缺少 ${key}`)
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(message)
  return value
}

function requireString(value: unknown, message: string): string {
  const text = readString(value)
  if (!text) throw new Error(message)
  return text
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function readRoomMode(value: unknown): RoomMode | undefined {
  return value === 'collaborative' || value === 'independent' ? value : undefined
}

function requireChat(value: unknown): GroupChat {
  if (!isRecord(value) || typeof value.id !== 'string' || !Array.isArray(value.roleIds)) throw new Error('群聊创建返回格式无效')
  return value as unknown as GroupChat
}

function requireMessage(value: unknown): GroupMessage {
  if (!isRecord(value) || typeof value.id !== 'string' || value.type !== 'user') throw new Error('任务消息返回格式无效')
  return value as unknown as GroupMessage
}

function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (['invalid_request', 'invalid_site_binding', 'invalid_prompt_mode', 'invalid_images', 'idempotency_conflict', 'role_busy', 'delivery_unknown', 'role_not_found', 'message_not_found', 'attachment_not_found', 'attachment_too_large'].includes(message)) return message
  if (message.includes('找不到群聊')) return 'chat_not_found'
  if (message.includes('找不到人员')) return 'role_not_found'
  if (message.includes('不支持')) return 'invalid_request'
  return 'internal_error'
}
