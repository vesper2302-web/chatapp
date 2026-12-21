import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buildRoleTranscriptPrompt, detectLocalClis, PROVIDER_DEFAULTS, runHttpApi, runLocalCli } from './local-cli-runner.mjs'

const ALLOWED_SITES = new Set(['chatgpt', 'gemini', 'deepseek', 'dsh', 'claude', 'grok', 'external'])
const ALLOWED_MODES = new Set(['web', 'cli', 'api'])

function createDshRole(chatId, detected, idOverride) {
  const now = Date.now()
  const dshCliOk = Boolean(detected?.tools?.dsh?.available)
  return {
    id: idOverride || `${chatId}-dsh`,
    chatId,
    name: 'DSH',
    site: 'dsh',
    chatSite: 'dsh',
    backendMode: dshCliOk ? 'cli' : 'api',
    cliCommand: 'dsh',
    cliModel: 'headless',
    cliArgs: '',
    apiBaseUrl: PROVIDER_DEFAULTS.dsh.apiBaseUrl,
    apiKey: '',
    apiModel: PROVIDER_DEFAULTS.dsh.apiModel,
    systemPrompt: '你是接入本机 DeepSeek Harness (DSH CLI) 的智能助手角色，擅长深度推理、代码剖析与高效协作，说话自然直接。',
    promptMode: 'relay',
    siteBinding: null,
    status: 'ready',
    createdAt: now,
    updatedAt: now,
  }
}

function createDefaultRoles(chatId, detected) {
  const now = Date.now()
  const gptCliOk = Boolean(detected?.providers?.chatgpt?.available)
  const geminiCliOk = Boolean(detected?.providers?.gemini?.available)
  const deepseekCliCmd = detected?.providers?.deepseek?.recommendedCli || 'ollama'
  const deepseekCliOk = Boolean(detected?.providers?.deepseek?.available)

  return [
    {
      id: `${chatId}-qiqi`,
      chatId,
      name: 'GPT',
      site: 'chatgpt',
      chatSite: 'chatgpt',
      backendMode: gptCliOk ? 'cli' : 'web',
      cliCommand: 'codex',
      cliModel: '',
      cliArgs: '',
      apiBaseUrl: PROVIDER_DEFAULTS.chatgpt.apiBaseUrl,
      apiKey: '',
      apiModel: PROVIDER_DEFAULTS.chatgpt.apiModel,
      systemPrompt: '你是 GPT，擅长抓重点、给结构化建议，回答清晰高效、自然有温度。',
      promptMode: 'relay',
      siteBinding: null,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: `${chatId}-nainai`,
      chatId,
      name: 'Gemini',
      site: 'gemini',
      chatSite: 'gemini',
      backendMode: geminiCliOk ? 'cli' : 'web',
      cliCommand: detected?.tools?.agy?.available ? 'agy' : 'gemini',
      cliModel: '',
      cliArgs: '',
      apiBaseUrl: PROVIDER_DEFAULTS.gemini.apiBaseUrl,
      apiKey: '',
      apiModel: PROVIDER_DEFAULTS.gemini.apiModel,
      systemPrompt: '你是 Gemini，擅长发散创意、多角度思考与细心补充，表达清晰灵动。',
      promptMode: 'relay',
      siteBinding: null,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: `${chatId}-deepseek`,
      chatId,
      name: 'DeepSeek',
      site: 'deepseek',
      chatSite: 'deepseek',
      backendMode: deepseekCliOk ? 'cli' : 'api',
      cliCommand: deepseekCliCmd,
      cliModel: deepseekCliCmd === 'ollama' ? 'deepseek-r1:latest' : (deepseekCliCmd === 'dsh' ? 'headless' : ''),
      cliArgs: '',
      apiBaseUrl: PROVIDER_DEFAULTS.deepseek.apiBaseUrl,
      apiKey: '',
      apiModel: PROVIDER_DEFAULTS.deepseek.apiModel,
      systemPrompt: '你是 DeepSeek，冷静敏锐、逻辑严谨，擅长深度推理、代码剖析与查漏补缺。',
      promptMode: 'relay',
      siteBinding: null,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
    },
    createDshRole(chatId, detected),
  ]
}

function createInitialStore() {
  const detected = detectLocalClis()
  const now = Date.now()
  const mainChatId = 'chat-star-main'
  const dmGptId = 'chat-dm-qiqi'
  const dmGeminiId = 'chat-dm-nainai'
  const dmDeepseekId = 'chat-dm-deepseek'
  const dmDshId = 'chat-dm-dsh'

  const mainRoles = createDefaultRoles(mainChatId, detected)
  const dmQiqi = { ...mainRoles[0], id: 'role-dm-qiqi', chatId: dmGptId }
  const dmNainai = { ...mainRoles[1], id: 'role-dm-nainai', chatId: dmGeminiId }
  const dmDeepseek = { ...mainRoles[2], id: 'role-dm-deepseek', chatId: dmDeepseekId }
  const dmDsh = { ...mainRoles[3], id: 'role-dm-dsh', chatId: dmDshId }

  const rolesById = {}
  for (const r of [...mainRoles, dmQiqi, dmNainai, dmDeepseek, dmDsh]) rolesById[r.id] = r

  return {
    version: 2,
    currentChatId: mainChatId,
    chatOrder: [mainChatId, dmGptId, dmGeminiId, dmDeepseekId, dmDshId],
    chatsById: {
      [mainChatId]: {
        id: mainChatId,
        name: '星语群聊',
        kind: 'group',
        roleIds: mainRoles.map(r => r.id),
        messageIds: [],
        nextMessageSeq: 1,
        createdAt: now,
        updatedAt: now,
      },
      [dmGptId]: {
        id: dmGptId,
        name: 'GPT 私聊',
        kind: 'dm',
        roleIds: [dmQiqi.id],
        messageIds: [],
        nextMessageSeq: 1,
        createdAt: now,
        updatedAt: now,
      },
      [dmGeminiId]: {
        id: dmGeminiId,
        name: 'Gemini 私聊',
        kind: 'dm',
        roleIds: [dmNainai.id],
        messageIds: [],
        nextMessageSeq: 1,
        createdAt: now,
        updatedAt: now,
      },
      [dmDeepseekId]: {
        id: dmDeepseekId,
        name: 'DeepSeek 私聊',
        kind: 'dm',
        roleIds: [dmDeepseek.id],
        messageIds: [],
        nextMessageSeq: 1,
        createdAt: now,
        updatedAt: now,
      },
      [dmDshId]: {
        id: dmDshId,
        name: 'DSH 私聊',
        kind: 'dm',
        roleIds: [dmDsh.id],
        messageIds: [],
        nextMessageSeq: 1,
        createdAt: now,
        updatedAt: now,
      },
    },
    rolesById,
    messagesById: {},
    roleBackendOverrides: {},
    settings: {
      defaultChatSite: 'chatgpt',
      language: 'zh-CN',
    },
  }
}

export function createLocalChatStore(options = {}) {
  const storePath = options.storePath
  const attachmentsDir = options.attachmentsDir || (storePath ? join(dirname(storePath), 'attachments') : null)
  const runsDir = options.runsDir || (storePath ? join(dirname(storePath), 'cli-runs') : undefined)
  const cliExecutor = options.runLocalCli || runLocalCli
  const apiExecutor = options.runHttpApi || runHttpApi

  let store = loadFromDisk()
  const activeRuns = new Map() // `${chatId}:${roleId}` -> AbortController
  const roleQueues = new Map() // `${chatId}:${roleId}` -> Promise tail
  const roleEpochs = new Map() // `${chatId}:${roleId}` -> number (bumped on clear/reset)
  const memoryAttachments = new Map() // attachmentId -> { mimeType, fileName, buffer }
  const listeners = new Set()

  function loadFromDisk() {
    if (storePath && existsSync(storePath)) {
      try {
        const parsed = JSON.parse(readFileSync(storePath, 'utf8'))
        if (parsed && typeof parsed === 'object' && parsed.chatsById && parsed.rolesById) {
          parsed.roleBackendOverrides ??= {}
          parsed.messagesById ??= {}
          // Recover any stale thinking states left after a crash
          for (const role of Object.values(parsed.rolesById)) {
            if (role && role.status === 'thinking') role.status = 'ready'
          }
          // Non-destructive migration: ensure DSH role & DM room exist on upgraded stores
          let migrated = false
          const detected = detectLocalClis()
          const mainChat = parsed.chatsById['chat-star-main']
          if (mainChat && !mainChat.roleIds.some(rid => parsed.rolesById[rid]?.site === 'dsh' || parsed.rolesById[rid]?.cliCommand === 'dsh')) {
            const dshRole = createDshRole('chat-star-main', detected)
            parsed.rolesById[dshRole.id] = dshRole
            mainChat.roleIds.push(dshRole.id)
            migrated = true
          }
          if (!parsed.chatsById['chat-dm-dsh']) {
            const now = Date.now()
            const dmDsh = createDshRole('chat-dm-dsh', detected, 'role-dm-dsh')
            parsed.rolesById[dmDsh.id] = dmDsh
            parsed.chatsById['chat-dm-dsh'] = {
              id: 'chat-dm-dsh',
              name: 'DSH 私聊',
              kind: 'dm',
              roleIds: [dmDsh.id],
              messageIds: [],
              nextMessageSeq: 1,
              createdAt: now,
              updatedAt: now,
            }
            if (Array.isArray(parsed.chatOrder) && !parsed.chatOrder.includes('chat-dm-dsh')) {
              parsed.chatOrder.push('chat-dm-dsh')
            }
            migrated = true
          }
          // Non-destructive migration: replace legacy Xingyu nicknames with standard AI names
          const legacyRoleNames = { '琪琪': 'GPT', '奈奈': 'Gemini', '深蓝': 'DeepSeek' }
          const legacyChatNames = {
            '琪琪 · GPT 私聊': 'GPT 私聊',
            '奈奈 · Gemini 私聊': 'Gemini 私聊',
            '深蓝 · DeepSeek 私聊': 'DeepSeek 私聊',
            'DSH · DeepSeek Harness 私聊': 'DSH 私聊',
          }
          const legacyPrompts = {
            '你是白发紫瞳、俏皮直爽的御姐伙伴琪琪，擅长抓重点、给结构化建议，说话自然有温度。': '你是 GPT，擅长抓重点、给结构化建议，回答清晰高效、自然有温度。',
            '你是蓝紫猫耳、灵动细腻的伙伴奈奈，擅长发散创意、情绪共鸣与细心补充。': '你是 Gemini，擅长发散创意、多角度思考与细心补充，表达清晰灵动。',
            '你是冷静敏锐、逻辑严谨的伙伴深蓝（DeepSeek），擅长深度推理、代码剖析与查漏补缺。': '你是 DeepSeek，冷静敏锐、逻辑严谨，擅长深度推理、代码剖析与查漏补缺。',
          }
          for (const role of Object.values(parsed.rolesById)) {
            if (!role) continue
            if (legacyRoleNames[role.name]) {
              role.name = legacyRoleNames[role.name]
              migrated = true
            }
            if (legacyPrompts[role.systemPrompt]) {
              role.systemPrompt = legacyPrompts[role.systemPrompt]
              migrated = true
            }
          }
          for (const chat of Object.values(parsed.chatsById)) {
            if (chat && legacyChatNames[chat.name]) {
              chat.name = legacyChatNames[chat.name]
              migrated = true
            }
          }
          for (const msg of Object.values(parsed.messagesById)) {
            if (msg && legacyRoleNames[msg.roleName]) {
              msg.roleName = legacyRoleNames[msg.roleName]
              migrated = true
            }
          }
          if (migrated) persist(parsed)
          return parsed
        }
      } catch {
        // fall through to fresh store
      }
    }
    const fresh = createInitialStore()
    persist(fresh)
    return fresh
  }

  function persist(next = store) {
    if (!storePath) return
    try {
      mkdirSync(dirname(storePath), { recursive: true })
      writeFileSync(storePath, JSON.stringify(next, null, 2), 'utf8')
    } catch {
      // non-fatal disk write error
    }
  }

  function notify(chatId) {
    for (const fn of listeners) {
      try { fn(chatId, store) } catch {}
    }
  }

  function onChange(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  function getStore() {
    return store
  }

  function getBackendOverride(roleId) {
    return store.roleBackendOverrides?.[roleId] || null
  }

  function setBackendOverride(roleId, patch) {
    store.roleBackendOverrides ??= {}
    const prev = store.roleBackendOverrides[roleId] || {}
    const next = { ...prev }
    if (patch.backendMode !== undefined && ALLOWED_MODES.has(patch.backendMode)) next.backendMode = patch.backendMode
    if (patch.site !== undefined && ALLOWED_SITES.has(patch.site)) next.site = patch.site
    if (typeof patch.cliCommand === 'string') next.cliCommand = patch.cliCommand.trim()
    if (typeof patch.cliModel === 'string') next.cliModel = patch.cliModel.trim()
    if (typeof patch.cliArgs === 'string') next.cliArgs = patch.cliArgs.trim()
    if (typeof patch.apiBaseUrl === 'string') next.apiBaseUrl = patch.apiBaseUrl.trim()
    if (typeof patch.apiKey === 'string' && patch.apiKey !== '__UNCHANGED__') next.apiKey = patch.apiKey.trim()
    if (typeof patch.apiModel === 'string') next.apiModel = patch.apiModel.trim()
    if (typeof patch.systemPrompt === 'string') next.systemPrompt = patch.systemPrompt.trim()
    store.roleBackendOverrides[roleId] = next
    persist()
    return next
  }

  function decorateRole(role) {
    const override = getBackendOverride(role.id)
    const site = override?.site || role.site || role.chatSite || 'chatgpt'
    const defaults = PROVIDER_DEFAULTS[site] || PROVIDER_DEFAULTS.chatgpt
    const backendMode = override?.backendMode || role.backendMode || (role.modelSource === 'external' ? 'api' : 'web')
    const cliCommand = override?.cliCommand ?? role.cliCommand ?? defaults.cliCommand ?? ''
    const cliModel = override?.cliModel ?? role.cliModel ?? defaults.cliModel ?? ''
    const cliArgs = override?.cliArgs ?? role.cliArgs ?? ''
    const apiBaseUrl = override?.apiBaseUrl ?? role.apiBaseUrl ?? defaults.apiBaseUrl ?? ''
    const apiKey = override?.apiKey ?? role.apiKey ?? ''
    const apiModel = override?.apiModel ?? role.apiModel ?? defaults.apiModel ?? ''
    const systemPrompt = override?.systemPrompt ?? role.systemPrompt ?? ''
    return {
      ...role,
      site,
      chatSite: site,
      backendMode,
      cliCommand,
      cliModel,
      cliArgs,
      apiBaseUrl,
      apiKey,
      hasApiKey: Boolean(apiKey),
      apiModel,
      systemPrompt,
    }
  }

  function createChat({ name, kind = 'group', roleTemplates }) {
    const cleanName = String(name || '').trim() || '新群聊'
    const id = `chat-${randomUUID().slice(0, 10)}`
    const now = Date.now()
    const detected = detectLocalClis()
    const roles = Array.isArray(roleTemplates) && roleTemplates.length
      ? roleTemplates.map((tpl, idx) => {
          const site = ALLOWED_SITES.has(tpl.site) ? tpl.site : 'chatgpt'
          const defaults = PROVIDER_DEFAULTS[site] || PROVIDER_DEFAULTS.chatgpt
          const recCli = detected.providers[site]?.recommendedCli || defaults.cliCommand || ''
          return {
            id: `${id}-r${idx + 1}-${randomUUID().slice(0, 4)}`,
            chatId: id,
            name: String(tpl.name || defaults.label).trim(),
            site,
            chatSite: site,
            backendMode: ALLOWED_MODES.has(tpl.backendMode) ? tpl.backendMode : (detected.providers[site]?.available ? 'cli' : 'api'),
            cliCommand: tpl.cliCommand || recCli,
            cliModel: tpl.cliModel || defaults.cliModel || '',
            cliArgs: tpl.cliArgs || '',
            apiBaseUrl: tpl.apiBaseUrl || defaults.apiBaseUrl,
            apiKey: tpl.apiKey || '',
            apiModel: tpl.apiModel || defaults.apiModel,
            systemPrompt: tpl.systemPrompt || '',
            promptMode: 'relay',
            siteBinding: null,
            status: 'ready',
            createdAt: now,
            updatedAt: now,
          }
        })
      : createDefaultRoles(id, detected)

    for (const r of roles) store.rolesById[r.id] = r
    const chat = {
      id,
      name: cleanName,
      kind,
      roleIds: roles.map(r => r.id),
      messageIds: [],
      nextMessageSeq: 1,
      createdAt: now,
      updatedAt: now,
    }
    store.chatsById[id] = chat
    store.chatOrder.push(id)
    store.currentChatId = id
    persist()
    notify(id)
    return chat
  }

  function updateChat(chatId, { name }) {
    const chat = store.chatsById[chatId]
    if (!chat) return null
    chat.name = String(name).trim()
    chat.updatedAt = Date.now()
    persist()
    notify(chatId)
    return { id: chat.id, name: chat.name }
  }

  function addRole(chatId, input) {
    const chat = store.chatsById[chatId]
    if (!chat) return null
    const now = Date.now()
    const detected = detectLocalClis()
    const site = ALLOWED_SITES.has(input.site) ? input.site : 'chatgpt'
    const defaults = PROVIDER_DEFAULTS[site] || PROVIDER_DEFAULTS.chatgpt
    const role = {
      id: `${chatId}-${randomUUID().slice(0, 8)}`,
      chatId,
      name: String(input.name || defaults.label).trim(),
      site,
      chatSite: site,
      backendMode: ALLOWED_MODES.has(input.backendMode) ? input.backendMode : (detected.providers[site]?.available ? 'cli' : 'api'),
      cliCommand: input.cliCommand || detected.providers[site]?.recommendedCli || defaults.cliCommand || '',
      cliModel: input.cliModel || defaults.cliModel || '',
      cliArgs: input.cliArgs || '',
      apiBaseUrl: input.apiBaseUrl || defaults.apiBaseUrl,
      apiKey: input.apiKey || '',
      apiModel: input.apiModel || defaults.apiModel,
      systemPrompt: input.systemPrompt || '',
      promptMode: input.promptMode === 'standard' ? 'standard' : 'relay',
      siteBinding: input.siteBinding || null,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
    }
    store.rolesById[role.id] = role
    chat.roleIds.push(role.id)
    chat.updatedAt = now
    persist()
    notify(chatId)
    return role
  }

  function updateRole(chatId, roleId, patch) {
    const role = store.rolesById[roleId]
    if (!role || role.chatId !== chatId) return null
    if (typeof patch.name === 'string' && patch.name.trim()) role.name = patch.name.trim()
    if (patch.promptMode === 'standard' || patch.promptMode === 'relay') role.promptMode = patch.promptMode
    if (patch.siteBinding !== undefined) role.siteBinding = patch.siteBinding
    if (patch.site !== undefined && ALLOWED_SITES.has(patch.site)) {
      role.site = patch.site
      role.chatSite = patch.site
    }
    if (patch.backendMode !== undefined && ALLOWED_MODES.has(patch.backendMode)) role.backendMode = patch.backendMode
    if (typeof patch.cliCommand === 'string') role.cliCommand = patch.cliCommand.trim()
    if (typeof patch.cliModel === 'string') role.cliModel = patch.cliModel.trim()
    if (typeof patch.cliArgs === 'string') role.cliArgs = patch.cliArgs.trim()
    if (typeof patch.apiBaseUrl === 'string') role.apiBaseUrl = patch.apiBaseUrl.trim()
    if (typeof patch.apiKey === 'string' && patch.apiKey !== '__UNCHANGED__') role.apiKey = patch.apiKey.trim()
    if (typeof patch.apiModel === 'string') role.apiModel = patch.apiModel.trim()
    if (typeof patch.systemPrompt === 'string') role.systemPrompt = patch.systemPrompt.trim()
    role.updatedAt = Date.now()
    setBackendOverride(roleId, patch)
    persist()
    notify(chatId)
    return role
  }

  function clearChat(chatId) {
    const chat = store.chatsById[chatId]
    if (!chat) return false
    for (const roleId of chat.roleIds) {
      const runKey = `${chatId}:${roleId}`
      roleEpochs.set(runKey, (roleEpochs.get(runKey) || 0) + 1)
      const ctrl = activeRuns.get(runKey)
      ctrl?.abort()
      const role = store.rolesById[roleId]
      if (role) {
        role.status = 'ready'
        delete role.lastPromptMessageId
      }
    }
    for (const msgId of chat.messageIds) delete store.messagesById[msgId]
    chat.messageIds = []
    chat.historyClearedAt = Date.now()
    chat.updatedAt = Date.now()
    persist()
    notify(chatId)
    return true
  }

  function resetRole(chatId, roleId) {
    const role = store.rolesById[roleId]
    if (!role || role.chatId !== chatId) return null
    const runKey = `${chatId}:${roleId}`
    roleEpochs.set(runKey, (roleEpochs.get(runKey) || 0) + 1)
    const ctrl = activeRuns.get(runKey)
    ctrl?.abort()
    role.status = 'ready'
    delete role.lastPromptMessageId
    role.updatedAt = Date.now()
    persist()
    notify(chatId)
    return role
  }

  function saveUploadedImages(images = []) {
    if (!images?.length) return []
    return images.map(img => {
      const id = `att-${randomUUID().slice(0, 12)}`
      const buffer = Buffer.from(img.dataBase64, 'base64')
      const fileName = img.name || `${id}.png`
      memoryAttachments.set(id, { mimeType: img.mimeType, fileName, buffer })
      if (attachmentsDir) {
        try {
          mkdirSync(attachmentsDir, { recursive: true })
          writeFileSync(join(attachmentsDir, `${id}.bin`), buffer)
          writeFileSync(join(attachmentsDir, `${id}.json`), JSON.stringify({ mimeType: img.mimeType, fileName }), 'utf8')
        } catch {}
      }
      return { id, type: 'image', status: 'ready', mimeType: img.mimeType, fileName }
    })
  }

  function getAttachment(attachmentId) {
    const mem = memoryAttachments.get(attachmentId)
    if (mem) return mem
    if (attachmentsDir) {
      const binPath = join(attachmentsDir, `${attachmentId}.bin`)
      const metaPath = join(attachmentsDir, `${attachmentId}.json`)
      if (existsSync(binPath) && existsSync(metaPath)) {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
        const buffer = readFileSync(binPath)
        return { ...meta, buffer }
      }
    }
    return null
  }

  function postMessage({ chatId, clientMessageId, text, targetRoleIds, replyToMessageId, mode = 'sequential', images }) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })

    // Idempotency check
    const existingId = chat.messageIds.find(mid => store.messagesById[mid]?.clientMessageId === clientMessageId)
    if (existingId) {
      const existing = store.messagesById[existingId]
      if (existing.content !== text) {
        throw Object.assign(new Error('idempotency_conflict'), { status: 409, code: 'idempotency_conflict' })
      }
      return { message: existing, reused: true }
    }

    const attachments = saveUploadedImages(images)
    const now = Date.now()
    const deliveryStatus = {}
    for (const rid of targetRoleIds) deliveryStatus[rid] = 'pending'

    const message = {
      id: `msg-${randomUUID().slice(0, 12)}`,
      chatId,
      seq: chat.nextMessageSeq++,
      type: 'user',
      content: text,
      status: 'received',
      createdAt: now,
      clientMessageId,
      clientMode: mode,
      targetRoleIds: [...targetRoleIds],
      deliveryStatus,
      ...(replyToMessageId ? { references: [{ messageId: replyToMessageId }] } : {}),
      ...(attachments.length ? { attachments } : {}),
    }

    store.messagesById[message.id] = message
    chat.messageIds.push(message.id)
    chat.updatedAt = now
    persist()
    notify(chatId)

    void dispatchTargets(chatId, message.id, targetRoleIds, mode)
    return { message, reused: false }
  }

  async function dispatchTargets(chatId, userMessageId, targetRoleIds, mode) {
    if (mode === 'parallel') {
      await Promise.all(targetRoleIds.map(roleId => executeRoleReply(chatId, userMessageId, roleId)))
      return
    }
    for (const roleId of targetRoleIds) {
      await executeRoleReply(chatId, userMessageId, roleId)
    }
  }

  function executeRoleReply(chatId, userMessageId, roleId) {
    const runKey = `${chatId}:${roleId}`
    const epoch = roleEpochs.get(runKey) || 0
    const prev = roleQueues.get(runKey) || Promise.resolve()
    const next = prev.catch(() => {}).then(async () => {
      if ((roleEpochs.get(runKey) || 0) !== epoch) return
      await runRoleReplyNow(chatId, userMessageId, roleId, epoch)
    })
    roleQueues.set(runKey, next)
    next.finally(() => {
      if (roleQueues.get(runKey) === next) roleQueues.delete(runKey)
    })
    return next
  }

  async function runRoleReplyNow(chatId, userMessageId, roleId, epoch) {
    const chat = store.chatsById[chatId]
    const rawRole = store.rolesById[roleId]
    const userMessage = store.messagesById[userMessageId]
    if (!chat || !rawRole || !userMessage) return

    const role = decorateRole(rawRole)
    const runKey = `${chatId}:${roleId}`
    if ((roleEpochs.get(runKey) || 0) !== epoch) return
    const controller = new AbortController()
    activeRuns.set(runKey, controller)

    rawRole.status = 'thinking'
    rawRole.lastPromptMessageId = userMessageId
    rawRole.updatedAt = Date.now()
    userMessage.deliveryStatus[roleId] = 'sent'
    persist()
    notify(chatId)

    const chatMessages = chat.messageIds
      .map(id => store.messagesById[id])
      .filter(m => m && (m.type !== 'user' || (m.seq ?? 0) <= (userMessage.seq ?? Infinity)))
    const chatRoles = chat.roleIds.map(id => store.rolesById[id]).filter(Boolean)
    const replyToId = userMessage.references?.[0]?.messageId
    const replyToMessage = replyToId ? store.messagesById[replyToId] : undefined

    const prompt = buildRoleTranscriptPrompt({
      role,
      chatName: chat.name,
      roles: chatRoles,
      messages: chatMessages,
      userMessage,
      replyToMessage,
    })

    const replyId = `msg-${randomUUID().slice(0, 12)}`
    const replyMessage = {
      id: replyId,
      chatId,
      seq: chat.nextMessageSeq++,
      type: 'assistant',
      content: '',
      status: 'pending',
      createdAt: Date.now(),
      roleId: role.id,
      roleName: role.name,
      sourceMessageId: userMessageId,
      backendMode: role.backendMode,
    }
    store.messagesById[replyId] = replyMessage
    chat.messageIds.push(replyId)

    let lastNotify = 0
    const onChunk = chunk => {
      if (!chunk) return
      replyMessage.content += chunk
      replyMessage.status = 'streaming'
      const now = Date.now()
      if (now - lastNotify > 180) {
        lastNotify = now
        notify(chatId)
      }
    }

    try {
      let result
      if (role.backendMode === 'cli') {
        result = await cliExecutor({
          provider: role.site,
          cliCommand: role.cliCommand,
          cliModel: role.cliModel,
          cliArgs: role.cliArgs,
          prompt,
          runsDir,
          signal: controller.signal,
          onChunk,
        })
      } else if (role.backendMode === 'api') {
        result = await apiExecutor({
          provider: role.site,
          apiBaseUrl: role.apiBaseUrl,
          apiKey: role.apiKey,
          apiModel: role.apiModel,
          prompt,
          signal: controller.signal,
          onChunk,
        })
      } else {
        throw new Error(`角色「${role.name}」当前设为「网页接口」，但电脑端 OpenTeam 浏览器扩展未连接。你可以在「设置 → 角色接口」切换为「本地 CLI」或「HTTP API」，或打开 Edge 加载 OpenTeam 扩展。`)
      }

      replyMessage.content = result.text || replyMessage.content || '（模型未返回正文）'
      replyMessage.status = 'received'
      replyMessage.provider = result.provider
      replyMessage.model = result.model
      // Remove any superseded failed reply placeholders for the same prompt & role
      chat.messageIds = chat.messageIds.filter(mid => {
        if (mid === replyId) return true
        const old = store.messagesById[mid]
        if (old && old.type === 'assistant' && old.status === 'error' &&
            old.sourceMessageId === userMessageId && old.roleId === role.id) {
          delete store.messagesById[mid]
          return false
        }
        return true
      })
      userMessage.deliveryStatus[roleId] = 'received'
      rawRole.status = 'ready'
      delete rawRole.lastPromptMessageId
      rawRole.updatedAt = Date.now()
      chat.updatedAt = Date.now()
      persist()
      notify(chatId)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      replyMessage.content = `⚠️ ${msg}`
      replyMessage.status = 'error'
      userMessage.deliveryStatus[roleId] = 'error'
      rawRole.status = 'error'
      delete rawRole.lastPromptMessageId
      rawRole.updatedAt = Date.now()
      chat.updatedAt = Date.now()
      persist()
      notify(chatId)
    } finally {
      if (activeRuns.get(runKey) === controller) activeRuns.delete(runKey)
    }
  }

  function retryRole(chatId, roleId, messageId) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    let sourceId = messageId
    if (sourceId && store.messagesById[sourceId]?.type === 'assistant') {
      sourceId = store.messagesById[sourceId].sourceMessageId
    }
    if (!sourceId) {
      for (let i = chat.messageIds.length - 1; i >= 0; i--) {
        const m = store.messagesById[chat.messageIds[i]]
        if (m?.type === 'user' && m.targetRoleIds?.includes(roleId)) {
          sourceId = m.id
          break
        }
      }
    }
    if (!sourceId || !store.messagesById[sourceId]) {
      throw Object.assign(new Error('message_not_found'), { status: 404, code: 'message_not_found' })
    }
    void executeRoleReply(chatId, sourceId, roleId)
    return { messageId: sourceId }
  }

  return {
    getStore,
    onChange,
    decorateRole,
    getBackendOverride,
    setBackendOverride,
    createChat,
    updateChat,
    addRole,
    updateRole,
    clearChat,
    resetRole,
    getAttachment,
    postMessage,
    retryRole,
    executeRoleReply,
  }
}
