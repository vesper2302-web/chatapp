import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buildRoleTranscriptPrompt, detectLocalClis, PROVIDER_DEFAULTS, runHttpApi, runLocalCli } from './local-cli-runner.mjs'
import { analyzeMessageVideos, buildVideosPromptSection } from './video-reader.mjs'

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

  const mainRoles = createDefaultRoles(mainChatId, detected)
  const dmQiqi = { ...mainRoles[0], id: 'role-dm-qiqi', chatId: dmGptId }
  const dmNainai = { ...mainRoles[1], id: 'role-dm-nainai', chatId: dmGeminiId }
  const dmDeepseek = { ...mainRoles[2], id: 'role-dm-deepseek', chatId: dmDeepseekId }

  const rolesById = {}
  for (const r of [...mainRoles, dmQiqi, dmNainai, dmDeepseek]) rolesById[r.id] = r

  return {
    version: 2,
    currentChatId: mainChatId,
    chatOrder: [mainChatId, dmGptId, dmGeminiId, dmDeepseekId],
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
  const voiceService = options.voiceService || null
  const videoAnalyzer = options.videoAnalyzer || analyzeMessageVideos
  const mcpManager = options.mcpManager || null
  const batchDelayMs = Number.isFinite(options.batchDelayMs) ? Math.max(0, options.batchDelayMs) : 1500
  const batchMaxWaitMs = Number.isFinite(options.batchMaxWaitMs) ? Math.max(batchDelayMs, options.batchMaxWaitMs) : 5500

  let store = loadFromDisk()
  const activeRuns = new Map() // `${chatId}:${roleId}` -> { controller, messageIds, replyId, superseded }
  const roleQueues = new Map() // `${chatId}:${roleId}` -> Promise tail
  const roleEpochs = new Map() // `${chatId}:${roleId}` -> number (bumped on clear/reset)
  const queuedRetrySources = new Map() // `${chatId}:${roleId}` -> Set<string>
  const pendingBatches = new Map() // chatId -> { roleMessageIds: Map<string, Set<string>>, mode: string, timer: any, firstAt: number }
  const activeDispatches = new Map() // chatId -> Set<{ pendingRoles: Map<string, string[]> }>
  const memoryAttachments = new Map() // attachmentId -> { mimeType, fileName, buffer }
  const listeners = new Set()

  function clearFailedRepliesForBatch(chat, roleId, sourceIdSet, keepId = null) {
    if (!chat || !roleId || !sourceIdSet?.size) return false
    let removed = false
    chat.messageIds = chat.messageIds.filter(mid => {
      if (mid === keepId) return true
      const old = store.messagesById[mid]
      if (!old || old.type !== 'assistant' || old.status !== 'error' || old.roleId !== roleId) return true
      const matches = sourceIdSet.has(old.sourceMessageId) ||
        (Array.isArray(old.sourceMessageIds) && old.sourceMessageIds.some(sid => sourceIdSet.has(sid)))
      if (!matches) return true
      delete store.messagesById[mid]
      removed = true
      return false
    })
    return removed
  }

  function loadFromDisk() {
    if (storePath && existsSync(storePath)) {
      try {
        const parsed = JSON.parse(readFileSync(storePath, 'utf8'))
        if (parsed && typeof parsed === 'object' && parsed.chatsById && parsed.rolesById) {
          parsed.roleBackendOverrides ??= {}
          parsed.messagesById ??= {}
          // Recover any stale thinking or error states left after a crash / restart
          for (const role of Object.values(parsed.rolesById)) {
            if (role && (role.status === 'thinking' || role.status === 'error')) role.status = 'ready'
          }
          // Migration: remove redundant DSH DM room (keep DeepSeek DM, which already uses DSH CLI when available)
          let migrated = false
          if (parsed.chatsById['chat-dm-dsh']) {
            const oldDshChat = parsed.chatsById['chat-dm-dsh']
            for (const rid of (oldDshChat.roleIds || [])) delete parsed.rolesById[rid]
            for (const mid of (oldDshChat.messageIds || [])) delete parsed.messagesById[mid]
            delete parsed.chatsById['chat-dm-dsh']
            if (Array.isArray(parsed.chatOrder)) {
              parsed.chatOrder = parsed.chatOrder.filter(cid => cid !== 'chat-dm-dsh')
            }
            if (parsed.currentChatId === 'chat-dm-dsh') {
              parsed.currentChatId = parsed.chatsById['chat-dm-deepseek'] ? 'chat-dm-deepseek' : (parsed.chatOrder?.[0] || 'chat-star-main')
            }
            migrated = true
          }
          if (parsed.rolesById['role-dm-dsh']) {
            delete parsed.rolesById['role-dm-dsh']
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
    const pending = pendingBatches.get(chatId)
    if (pending) {
      clearTimeout(pending.timer)
      pendingBatches.delete(chatId)
    }
    const dispatches = activeDispatches.get(chatId)
    if (dispatches) {
      for (const d of dispatches) d.pendingRoles.clear()
      activeDispatches.delete(chatId)
    }
    for (const roleId of chat.roleIds) {
      const runKey = `${chatId}:${roleId}`
      queuedRetrySources.delete(runKey)
      roleEpochs.set(runKey, (roleEpochs.get(runKey) || 0) + 1)
      const active = activeRuns.get(runKey)
      if (active) {
        active.superseded = true
        active.controller?.abort()
      }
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
    const pending = pendingBatches.get(chatId)
    if (pending) {
      pending.roleMessageIds.delete(roleId)
      if (pending.roleMessageIds.size === 0) {
        clearTimeout(pending.timer)
        pendingBatches.delete(chatId)
      }
    }
    const dispatches = activeDispatches.get(chatId)
    if (dispatches) {
      for (const d of dispatches) d.pendingRoles.delete(roleId)
    }
    const runKey = `${chatId}:${roleId}`
    queuedRetrySources.delete(runKey)
    roleEpochs.set(runKey, (roleEpochs.get(runKey) || 0) + 1)
    const active = activeRuns.get(runKey)
    if (active) {
      active.superseded = true
      active.controller?.abort()
    }
    role.status = 'ready'
    delete role.lastPromptMessageId
    role.updatedAt = Date.now()
    persist()
    notify(chatId)
    return role
  }

  function saveUploadedAttachments(images = [], files = []) {
    const out = []
    for (const img of (images || [])) {
      const id = `att-${randomUUID().slice(0, 12)}`
      const buffer = Buffer.from(img.dataBase64, 'base64')
      const fileName = img.name || `${id}.png`
      memoryAttachments.set(id, { type: 'image', mimeType: img.mimeType, fileName, size: buffer.length, buffer })
      if (attachmentsDir) {
        try {
          mkdirSync(attachmentsDir, { recursive: true })
          writeFileSync(join(attachmentsDir, `${id}.bin`), buffer)
          writeFileSync(join(attachmentsDir, `${id}.json`), JSON.stringify({ type: 'image', mimeType: img.mimeType, fileName, size: buffer.length }), 'utf8')
        } catch {}
      }
      out.push({ id, type: 'image', status: 'ready', mimeType: img.mimeType, fileName, size: buffer.length })
    }
    for (const file of (files || [])) {
      const id = `att-${randomUUID().slice(0, 12)}`
      const buffer = Buffer.from(file.dataBase64 || '', 'base64')
      const fileName = file.name || `${id}.bin`
      const mimeType = file.mimeType || 'application/octet-stream'
      memoryAttachments.set(id, { type: 'file', mimeType, fileName, size: buffer.length, buffer })
      if (attachmentsDir) {
        try {
          mkdirSync(attachmentsDir, { recursive: true })
          writeFileSync(join(attachmentsDir, `${id}.bin`), buffer)
          writeFileSync(join(attachmentsDir, `${id}.json`), JSON.stringify({ type: 'file', mimeType, fileName, size: buffer.length }), 'utf8')
        } catch {}
      }
      out.push({ id, type: 'file', status: 'ready', mimeType, fileName, size: buffer.length })
    }
    return out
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

  function postMessage({ chatId, clientMessageId, text, targetRoleIds, replyToMessageId, mode = 'sequential', images, files }) {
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

    const attachments = saveUploadedAttachments(images, files)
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

    scheduleBatchDispatch(chatId, message.id, targetRoleIds, mode)
    return { message, reused: false }
  }

  function supersedeActiveRoleRun(chatId, roleId) {
    const carried = []
    const dispatches = activeDispatches.get(chatId)
    if (dispatches) {
      for (const d of dispatches) {
        const queuedIds = d.pendingRoles.get(roleId)
        if (queuedIds) {
          carried.push(...queuedIds)
          d.pendingRoles.delete(roleId)
        }
      }
    }
    const runKey = `${chatId}:${roleId}`
    const active = activeRuns.get(runKey)
    if (active && !active.superseded) {
      active.superseded = true
      if (Array.isArray(active.messageIds)) carried.push(...active.messageIds)
      // Silently remove the superseded unfinished assistant placeholder so no error bubble appears
      const chat = store.chatsById[chatId]
      let removedDraft = false
      if (chat && active.replyId) {
        const draft = store.messagesById[active.replyId]
        if (draft && draft.type === 'assistant' && draft.status !== 'received') {
          chat.messageIds = chat.messageIds.filter(mid => mid !== active.replyId)
          delete store.messagesById[active.replyId]
          removedDraft = true
        }
      }
      if (removedDraft) {
        persist()
        notify(chatId)
      }
      try { active.controller.abort() } catch {}
    }
    return carried
  }

  function isHardStopCommand(text = '') {
    const clean = String(text || '').trim().toLowerCase()
    return /^(停止|别打了|停下|退出|不打了|stop|cancel|abort)$/.test(clean)
  }

  function findActiveLiveRun({ chatId = '', roleId = '' } = {}) {
    if (chatId && roleId) {
      const exact = activeRuns.get(`${chatId}:${roleId}`)
      if (exact && !exact.superseded) return exact
    }
    let latest = null
    for (const entry of activeRuns.values()) {
      if (!entry || entry.superseded) continue
      if (chatId && entry.chatId !== chatId) continue
      if (roleId && entry.roleId !== roleId) continue
      if (!latest || (entry.startedAt || 0) > (latest.startedAt || 0)) latest = entry
    }
    return latest
  }

  function postLiveUpdate({ chatId = '', roleId = '', text = '' } = {}) {
    const cleanText = String(text || '').trim()
    if (!cleanText) throw Object.assign(new Error('播报内容不能为空'), { status: 400, code: 'empty_live_update' })
    const active = findActiveLiveRun({ chatId, roleId })
    const targetChatId = active?.chatId || chatId
    const targetRoleId = active?.roleId || roleId
    const chat = targetChatId ? store.chatsById[targetChatId] : null
    if (!chat) throw Object.assign(new Error('没有正在运行中的会话'), { status: 404, code: 'no_active_run' })
    const role = targetRoleId ? store.rolesById[targetRoleId] : null
    if (active) {
      active.liveCoopActive = true
      active.liveUpdatesSent = (active.liveUpdatesSent || 0) + 1
    }
    const now = Date.now()
    const msg = {
      id: `msg-${randomUUID().slice(0, 12)}`,
      chatId: chat.id,
      seq: chat.nextMessageSeq++,
      type: 'assistant',
      roleId: role?.id || targetRoleId || '',
      roleName: role?.name || 'AI',
      content: cleanText.slice(0, 4000),
      status: 'received',
      liveUpdate: true,
      createdAt: now,
    }
    store.messagesById[msg.id] = msg
    chat.messageIds.push(msg.id)
    chat.updatedAt = now
    persist()
    notify(chat.id)
    return { ok: true, message: msg, chatId: chat.id, roleId: msg.roleId }
  }

  function consumeLiveInbox({ chatId = '', roleId = '' } = {}) {
    const active = findActiveLiveRun({ chatId, roleId })
    if (!active) return { ok: true, active: false, count: 0, messages: [] }
    active.liveCoopActive = true
    const drained = active.liveInbox.splice(0, active.liveInbox.length)
    return {
      ok: true,
      active: true,
      chatId: active.chatId,
      roleId: active.roleId,
      count: drained.length,
      messages: drained,
    }
  }

  function shouldRouteToLiveInbox(active, userMessage) {
    if (!active || active.superseded) return false
    if (isHardStopCommand(userMessage?.content)) return false
    if (active.liveCoopActive) return true
    const mcpCfg = mcpManager?.getConfig?.()
    const mcpDesktop = Boolean(mcpCfg?.enabled && mcpCfg?.allowDesktopControl !== false && (mcpManager?.getEnabledServers?.()?.length || 0) > 0)
    return mcpDesktop && (Date.now() - (active.startedAt || 0)) >= 8_000
  }

  function scheduleBatchDispatch(chatId, userMessageId, targetRoleIds, mode) {
    const userMessage = store.messagesById[userMessageId]
    const remainingTargets = []
    let routedAny = false
    for (const rid of targetRoleIds) {
      const active = activeRuns.get(`${chatId}:${rid}`)
      if (shouldRouteToLiveInbox(active, userMessage)) {
        active.liveCoopActive = true
        active.liveInbox.push({
          id: userMessage.id,
          seq: userMessage.seq,
          text: String(userMessage.content || ''),
          createdAt: userMessage.createdAt || Date.now(),
        })
        userMessage.deliveryStatus ??= {}
        userMessage.deliveryStatus[rid] = 'live_queued'
        routedAny = true
      } else {
        remainingTargets.push(rid)
      }
    }
    if (routedAny) {
      persist()
      notify(chatId)
    }
    if (!remainingTargets.length) return

    let batch = pendingBatches.get(chatId)
    const now = Date.now()
    if (!batch) {
      batch = { roleMessageIds: new Map(), mode, timer: null, firstAt: now }
      pendingBatches.set(chatId, batch)
    }
    for (const rid of remainingTargets) {
      let msgSet = batch.roleMessageIds.get(rid)
      if (!msgSet) {
        msgSet = new Set()
        batch.roleMessageIds.set(rid, msgSet)
      }
      const carried = supersedeActiveRoleRun(chatId, rid)
      for (const oldId of carried) msgSet.add(oldId)
      msgSet.add(userMessageId)
    }
    batch.mode = mode || batch.mode || 'sequential'

    if (batch.timer) clearTimeout(batch.timer)
    const flush = () => {
      const current = pendingBatches.get(chatId)
      if (!current) return
      pendingBatches.delete(chatId)
      const roleEntries = []
      for (const [rid, msgSet] of current.roleMessageIds.entries()) {
        const orderedIds = [...msgSet]
          .filter(id => Boolean(store.messagesById[id]))
          .sort((a, b) => (store.messagesById[a]?.seq ?? 0) - (store.messagesById[b]?.seq ?? 0))
        if (orderedIds.length) roleEntries.push([rid, orderedIds])
      }
      if (!roleEntries.length) return
      void dispatchTargets(chatId, roleEntries, current.mode)
    }

    const elapsed = now - batch.firstAt
    const waitMs = batchDelayMs <= 0 ? 0 : Math.max(0, Math.min(batchDelayMs, batchMaxWaitMs - elapsed))
    if (waitMs === 0) {
      flush()
    } else {
      batch.timer = setTimeout(flush, waitMs)
    }
  }

  async function dispatchTargets(chatId, roleEntries, mode) {
    const dispatchEntry = { pendingRoles: new Map(roleEntries) }
    let set = activeDispatches.get(chatId)
    if (!set) {
      set = new Set()
      activeDispatches.set(chatId, set)
    }
    set.add(dispatchEntry)
    try {
      if (mode === 'parallel') {
        const tasks = roleEntries.map(([roleId]) => {
          const ids = dispatchEntry.pendingRoles.get(roleId)
          if (!ids) return Promise.resolve()
          dispatchEntry.pendingRoles.delete(roleId)
          return executeRoleReply(chatId, ids, roleId)
        })
        await Promise.all(tasks)
        return
      }
      for (const [roleId] of roleEntries) {
        const ids = dispatchEntry.pendingRoles.get(roleId)
        if (!ids) continue
        dispatchEntry.pendingRoles.delete(roleId)
        await executeRoleReply(chatId, ids, roleId)
      }
    } finally {
      set.delete(dispatchEntry)
      if (set.size === 0) activeDispatches.delete(chatId)
    }
  }

  function executeRoleReply(chatId, userMessageIds, roleId) {
    const ids = Array.isArray(userMessageIds) ? userMessageIds : [userMessageIds]
    const runKey = `${chatId}:${roleId}`
    const epoch = roleEpochs.get(runKey) || 0
    const prev = roleQueues.get(runKey) || Promise.resolve()
    const next = prev.catch(() => {}).then(async () => {
      if ((roleEpochs.get(runKey) || 0) !== epoch) return
      await runRoleReplyNow(chatId, ids, roleId, epoch)
    })
    roleQueues.set(runKey, next)
    next.finally(() => {
      if (roleQueues.get(runKey) === next) roleQueues.delete(runKey)
    })
    return next
  }

  async function runRoleReplyNow(chatId, userMessageIds, roleId, epoch) {
    const chat = store.chatsById[chatId]
    const rawRole = store.rolesById[roleId]
    const batchMessages = userMessageIds.map(id => store.messagesById[id]).filter(Boolean)
    const userMessage = batchMessages.at(-1)
    if (!chat || !rawRole || !userMessage) return

    const role = decorateRole(rawRole)
    const runKey = `${chatId}:${roleId}`
    if ((roleEpochs.get(runKey) || 0) !== epoch) return
    const controller = new AbortController()
    const replyId = `msg-${randomUUID().slice(0, 12)}`
    const runEntry = {
      controller,
      chatId,
      roleId,
      messageIds: batchMessages.map(m => m.id),
      replyId,
      superseded: false,
      startedAt: Date.now(),
      liveInbox: [],
      liveUpdatesSent: 0,
      liveCoopActive: false,
    }
    activeRuns.set(runKey, runEntry)

    const batchIdSet = new Set(batchMessages.map(m => m.id))
    clearFailedRepliesForBatch(chat, roleId, batchIdSet)

    rawRole.status = 'thinking'
    rawRole.lastPromptMessageId = userMessage.id
    rawRole.updatedAt = Date.now()
    for (const um of batchMessages) {
      um.deliveryStatus ??= {}
      um.deliveryStatus[roleId] = 'sent'
    }
    persist()
    notify(chatId)

    const maxSeq = Math.max(...batchMessages.map(m => m.seq ?? 0))
    const chatMessages = chat.messageIds
      .map(id => store.messagesById[id])
      .filter(m => m && (m.type !== 'user' || (m.seq ?? 0) <= maxSeq))
    const chatRoles = chat.roleIds.map(id => store.rolesById[id]).filter(Boolean)
    const replyToId = [...batchMessages].reverse().find(m => m.references?.[0]?.messageId)?.references?.[0]?.messageId
    const replyToMessage = replyToId ? store.messagesById[replyToId] : undefined

    const prompt = buildRoleTranscriptPrompt({
      role,
      chatName: chat.name,
      roles: chatRoles,
      messages: chatMessages,
      userMessage,
      userMessages: batchMessages,
      replyToMessage,
    })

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
      sourceMessageId: userMessage.id,
      ...(batchMessages.length > 1 ? { sourceMessageIds: batchMessages.map(m => m.id) } : {}),
      backendMode: role.backendMode,
    }
    store.messagesById[replyId] = replyMessage
    chat.messageIds.push(replyId)

    let streamedText = ''
    const onChunk = chunk => {
      if (!chunk || runEntry.superseded) return
      streamedText += chunk
    }

    const imageInputs = []
    const fileInputs = []
    const seenAttIds = new Set()
    const collectAttachments = (msg) => {
      if (!msg?.attachments?.length) return
      for (const att of msg.attachments) {
        if (!att?.id || seenAttIds.has(att.id)) continue
        const loaded = getAttachment(att.id)
        if (!loaded?.buffer) continue
        seenAttIds.add(att.id)
        if (att.type === 'image') {
          imageInputs.push({
            id: att.id,
            mimeType: loaded.mimeType || att.mimeType || 'image/png',
            fileName: loaded.fileName || att.fileName || `${att.id}.png`,
            buffer: loaded.buffer,
          })
        } else {
          fileInputs.push({
            id: att.id,
            mimeType: loaded.mimeType || att.mimeType || 'application/octet-stream',
            fileName: loaded.fileName || att.fileName || `${att.id}.bin`,
            size: loaded.buffer.length,
            buffer: loaded.buffer,
          })
        }
      }
    }
    if (replyToMessage) collectAttachments(replyToMessage)
    for (const um of batchMessages) collectAttachments(um)

    let effectivePrompt = prompt
    try {
      const videoTexts = [
        ...(replyToMessage?.content ? [replyToMessage.content] : []),
        ...batchMessages.map(m => m.content || ''),
      ]
      const videoResults = await videoAnalyzer({
        texts: videoTexts,
        files: fileInputs,
        voiceService,
        signal: controller.signal,
      })
      if (runEntry.superseded || controller.signal.aborted) {
        if (store.messagesById[replyId]) {
          chat.messageIds = chat.messageIds.filter(mid => mid !== replyId)
          delete store.messagesById[replyId]
          persist()
          notify(chatId)
        }
        return
      }
      if (Array.isArray(videoResults) && videoResults.length) {
        effectivePrompt += buildVideosPromptSection(videoResults)
        for (const vr of videoResults) {
          if (!Array.isArray(vr?.keyframes)) continue
          for (const frame of vr.keyframes) {
            if (imageInputs.length >= 8) break
            if (frame?.buffer) {
              imageInputs.push({
                id: `vframe-${randomUUID().slice(0, 8)}`,
                mimeType: frame.mimeType || 'image/jpeg',
                fileName: frame.fileName || 'video-frame.jpg',
                buffer: frame.buffer,
              })
            }
          }
        }
      }
    } catch (videoErr) {
      console.warn(`[local-store] video analysis warning: ${videoErr?.message || videoErr}`)
    }

    try {
      let result
      if (role.backendMode === 'cli') {
        result = await cliExecutor({
          provider: role.site,
          cliCommand: role.cliCommand,
          cliModel: role.cliModel,
          cliArgs: role.cliArgs,
          prompt: effectivePrompt,
          images: imageInputs,
          files: fileInputs,
          runsDir,
          signal: controller.signal,
          onChunk,
          mcpManager,
        })
      } else if (role.backendMode === 'api') {
        result = await apiExecutor({
          provider: role.site,
          apiBaseUrl: role.apiBaseUrl,
          apiKey: role.apiKey,
          apiModel: role.apiModel,
          prompt: effectivePrompt,
          images: imageInputs,
          files: fileInputs,
          signal: controller.signal,
          onChunk,
          mcpManager,
        })
      } else {
        throw new Error(`角色「${role.name}」当前设为「网页接口」，但电脑端 OpenTeam 浏览器扩展未连接。你可以在「设置 → 角色接口」切换为「本地 CLI」或「HTTP API」，或打开 Edge 加载 OpenTeam 扩展。`)
      }

      if (runEntry.superseded) return

      replyMessage.content = result.text || streamedText || '（模型未返回正文）'
      replyMessage.status = 'received'
      replyMessage.provider = result.provider
      replyMessage.model = result.model
      // Remove any superseded failed reply placeholders for the same prompt batch & role
      clearFailedRepliesForBatch(chat, role.id, batchIdSet, replyId)
      for (const um of batchMessages) {
        um.deliveryStatus ??= {}
        um.deliveryStatus[roleId] = 'received'
      }
      rawRole.status = 'ready'
      delete rawRole.lastPromptMessageId
      rawRole.updatedAt = Date.now()
      chat.updatedAt = Date.now()
      persist()
      notify(chatId)
    } catch (error) {
      if (runEntry.superseded) {
        // Silently absorbed into the new combined batch or cleared — no error bubble, no error state
        if (store.messagesById[replyId]) {
          chat.messageIds = chat.messageIds.filter(mid => mid !== replyId)
          delete store.messagesById[replyId]
          persist()
          notify(chatId)
        }
        return
      }
      const msg = error instanceof Error ? error.message : String(error)
      console.warn(`[local-store] role=${role.name}(${role.backendMode}) failed: ${msg.slice(0, 220)}`)
      replyMessage.content = `⚠️ ${msg}`
      replyMessage.status = 'error'
      for (const um of batchMessages) {
        um.deliveryStatus ??= {}
        um.deliveryStatus[roleId] = 'error'
      }
      rawRole.status = 'error'
      delete rawRole.lastPromptMessageId
      rawRole.updatedAt = Date.now()
      chat.updatedAt = Date.now()
      persist()
      notify(chatId)
    } finally {
      if (activeRuns.get(runKey) === runEntry) activeRuns.delete(runKey)
    }
  }

  function deleteMessage(chatId, messageId) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    const msg = store.messagesById[messageId]
    if (!msg || msg.chatId !== chatId) {
      throw Object.assign(new Error('message_not_found'), { status: 404, code: 'message_not_found' })
    }

    const removedIds = [messageId]
    if (msg.type === 'user') {
      const pending = pendingBatches.get(chatId)
      if (pending) {
        for (const [rid, msgSet] of pending.roleMessageIds.entries()) {
          msgSet.delete(messageId)
          if (msgSet.size === 0) pending.roleMessageIds.delete(rid)
        }
        if (pending.roleMessageIds.size === 0) {
          clearTimeout(pending.timer)
          pendingBatches.delete(chatId)
        }
      }
      const dispatches = activeDispatches.get(chatId)
      if (dispatches) {
        for (const d of dispatches) {
          for (const [rid, ids] of d.pendingRoles.entries()) {
            const nextIds = ids.filter(id => id !== messageId)
            if (nextIds.length === 0) d.pendingRoles.delete(rid)
            else d.pendingRoles.set(rid, nextIds)
          }
        }
      }
      for (const roleId of chat.roleIds) {
        const runKey = `${chatId}:${roleId}`
        const active = activeRuns.get(runKey)
        if (active && !active.superseded && Array.isArray(active.messageIds) && active.messageIds.includes(messageId)) {
          active.messageIds = active.messageIds.filter(id => id !== messageId)
          if (active.messageIds.length === 0) {
            active.superseded = true
            if (active.replyId && store.messagesById[active.replyId]?.status !== 'received') {
              chat.messageIds = chat.messageIds.filter(mid => mid !== active.replyId)
              delete store.messagesById[active.replyId]
              removedIds.push(active.replyId)
            }
            const role = store.rolesById[roleId]
            if (role) {
              role.status = 'ready'
              delete role.lastPromptMessageId
              role.updatedAt = Date.now()
            }
            try { active.controller.abort() } catch {}
          }
        }
      }
    } else if (msg.type === 'assistant' && msg.roleId) {
      const runKey = `${chatId}:${msg.roleId}`
      const active = activeRuns.get(runKey)
      if (active && active.replyId === messageId && !active.superseded) {
        active.superseded = true
        const role = store.rolesById[msg.roleId]
        if (role) {
          role.status = 'ready'
          delete role.lastPromptMessageId
          role.updatedAt = Date.now()
        }
        try { active.controller.abort() } catch {}
      }
    }

    chat.messageIds = chat.messageIds.filter(mid => mid !== messageId)
    delete store.messagesById[messageId]
    chat.updatedAt = Date.now()
    persist()
    notify(chatId)
    return { ok: true, id: messageId, chatId, removedIds }
  }

  function retryRole(chatId, roleId, messageId) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    let sourceId = messageId
    let sourceIds = null
    if (sourceId && store.messagesById[sourceId]?.type === 'assistant') {
      const assistantMsg = store.messagesById[sourceId]
      sourceId = assistantMsg.sourceMessageId
      if (Array.isArray(assistantMsg.sourceMessageIds) && assistantMsg.sourceMessageIds.length) {
        sourceIds = assistantMsg.sourceMessageIds.filter(id => Boolean(store.messagesById[id]))
      }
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
    const targetIds = sourceIds?.length ? sourceIds : [sourceId]
    const targetIdSet = new Set(targetIds)
    const runKey = `${chatId}:${roleId}`
    const rawRole = store.rolesById[roleId]

    // Deduplicate concurrent/rapid retries for the same prompt & role
    const active = activeRuns.get(runKey)
    const alreadyActive = Boolean(active && !active.superseded && Array.isArray(active.messageIds) && active.messageIds.some(id => targetIdSet.has(id)))
    const queuedSet = queuedRetrySources.get(runKey)
    const alreadyQueued = Boolean(queuedSet && targetIds.some(id => queuedSet.has(id)))
    const cleared = clearFailedRepliesForBatch(chat, roleId, targetIdSet)
    if (alreadyActive || alreadyQueued) {
      if (cleared) {
        persist()
        notify(chatId)
      }
      return { messageId: sourceId, deduplicated: true }
    }

    // Immediately clear failed bubble and reflect thinking state before async execution begins
    for (const tid of targetIds) {
      const um = store.messagesById[tid]
      if (um) {
        um.deliveryStatus ??= {}
        um.deliveryStatus[roleId] = 'pending'
      }
    }
    if (rawRole) {
      rawRole.status = 'thinking'
      rawRole.lastPromptMessageId = targetIds.at(-1)
      rawRole.updatedAt = Date.now()
    }
    persist()
    notify(chatId)

    const nextQueued = queuedSet || new Set()
    for (const tid of targetIds) nextQueued.add(tid)
    queuedRetrySources.set(runKey, nextQueued)
    const task = executeRoleReply(chatId, targetIds, roleId)
    void task.finally(() => {
      const currentSet = queuedRetrySources.get(runKey)
      if (!currentSet) return
      for (const tid of targetIds) currentSet.delete(tid)
      if (currentSet.size === 0) queuedRetrySources.delete(runKey)
    })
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
    postLiveUpdate,
    consumeLiveInbox,
    deleteMessage,
    retryRole,
    executeRoleReply,
  }
}
