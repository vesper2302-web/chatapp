import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buildRoleTranscriptPrompt, detectLocalClis, formatFriendlyError, PROVIDER_DEFAULTS, runHttpApi, runLocalCli } from './local-cli-runner.mjs'
import { createSecretVault } from './secret-vault.mjs'
import { createSqlitePersistence } from './sqlite-store.mjs'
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
    version: 3,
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
  const dbPath = options.dbPath ?? (storePath ? (storePath.endsWith('.db') ? storePath : join(dirname(storePath), 'xingyu-v3.db')) : ':memory:')
  const baseDataDir = dbPath !== ':memory:' ? dirname(dbPath) : (storePath ? dirname(storePath) : null)
  const attachmentsDir = options.attachmentsDir || (baseDataDir ? join(baseDataDir, 'attachments') : null)
  const runsDir = options.runsDir || (baseDataDir ? join(baseDataDir, 'cli-runs') : undefined)
  const vaultPath = options.vaultPath ?? (baseDataDir ? join(baseDataDir, 'secrets.dpapi.json') : null)
  const vault = options.vault ?? createSecretVault({
    vaultPath,
    disableDpapi: options.disableDpapi ?? !vaultPath,
  })
  const sqlite = createSqlitePersistence({
    dbPath,
    backupsDir: options.backupsDir,
    vault,
  })
  const cliExecutor = options.runLocalCli || runLocalCli
  const apiExecutor = options.runHttpApi || runHttpApi
  const voiceService = options.voiceService || null
  const videoAnalyzer = options.videoAnalyzer || analyzeMessageVideos
  const mcpManager = options.mcpManager || null
  const batchDelayMs = Number.isFinite(options.batchDelayMs) ? Math.max(0, options.batchDelayMs) : 1500
  const batchMaxWaitMs = Number.isFinite(options.batchMaxWaitMs) ? Math.max(batchDelayMs, options.batchMaxWaitMs) : 5500
  const autoResumeInterrupted = Boolean(options.autoResumeInterrupted)
  let closed = false
  let pendingResumes = []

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
    // 1. Primary v3 storage: SQLite WAL + DPAPI secret vault
    const fromSqlite = sqlite.loadFullStore()
    if (fromSqlite) {
      let dirty = false
      const resumeSeen = new Set()
      const recordResume = (chatId, roleId, sourceMessageId) => {
        if (!chatId || !roleId || !sourceMessageId) return
        const key = `${chatId}:${roleId}:${sourceMessageId}`
        if (resumeSeen.has(key)) return
        resumeSeen.add(key)
        pendingResumes.push({ chatId, roleId, sourceMessageId })
      }
      if (Array.isArray(fromSqlite.interruptedReplies) && fromSqlite.interruptedReplies.length) {
        for (const item of fromSqlite.interruptedReplies) {
          const msg = fromSqlite.messagesById[item.replyId]
          if (msg && msg.status === 'pending') {
            msg.status = 'error'
            msg.content = '⚠️ 上次回复因服务重启被中断，点击重试可继续。'
            dirty = true
          }
          const src = item.sourceMessageId ? fromSqlite.messagesById[item.sourceMessageId] : null
          if (src && item.roleId) {
            src.deliveryStatus ??= {}
            if (src.deliveryStatus[item.roleId] !== 'received') {
              src.deliveryStatus[item.roleId] = 'error'
              dirty = true
            }
          }
          recordResume(item.chatId, item.roleId, item.sourceMessageId)
        }
      }
      // Also detect orphaned user turns whose deliveryStatus stayed pending/sent without any reply row
      for (const chat of Object.values(fromSqlite.chatsById || {})) {
        const msgs = (chat.messageIds || []).map(id => fromSqlite.messagesById[id]).filter(Boolean)
        for (const um of msgs) {
          if (um.type !== 'user' || !Array.isArray(um.targetRoleIds) || !um.targetRoleIds.length) continue
          for (const rid of um.targetRoleIds) {
            const st = um.deliveryStatus?.[rid]
            if (st !== 'pending' && st !== 'sent' && st !== 'dispatching') continue
            const hasReply = msgs.some(m =>
              m.type === 'assistant' && m.roleId === rid &&
              (m.sourceMessageId === um.id || (Array.isArray(m.sourceMessageIds) && m.sourceMessageIds.includes(um.id)))
            )
            um.deliveryStatus[rid] = 'error'
            dirty = true
            if (!hasReply) {
              const role = fromSqlite.rolesById[rid]
              const errId = `msg-${randomUUID().slice(0, 12)}`
              const errMsg = {
                id: errId,
                chatId: chat.id,
                seq: chat.nextMessageSeq++,
                type: 'assistant',
                content: '⚠️ 上次回复因服务重启被中断，点击重试可继续。',
                status: 'error',
                createdAt: Date.now(),
                roleId: rid,
                roleName: role?.name || 'AI',
                sourceMessageId: um.id,
              }
              fromSqlite.messagesById[errId] = errMsg
              chat.messageIds.push(errId)
            }
            recordResume(chat.id, rid, um.id)
          }
        }
      }
      delete fromSqlite.interruptedReplies
      try { sqlite.purgeExpiredTombstones() } catch {}
      if (dirty) sqlite.saveFullStore(fromSqlite)
      setTimeout(() => { try { sqlite.ensureDailyBackup() } catch {} }, 1500).unref?.()
      return fromSqlite
    }
    // 2. One-time seamless migration from legacy JSON storePath if present
    if (storePath && storePath.endsWith('.json') && existsSync(storePath)) {
      try {
        const parsed = JSON.parse(readFileSync(storePath, 'utf8'))
        if (parsed && typeof parsed === 'object' && parsed.chatsById && parsed.rolesById) {
          parsed.version = 3
          parsed.roleBackendOverrides ??= {}
          parsed.messagesById ??= {}
          for (const role of Object.values(parsed.rolesById)) {
            if (role && (role.status === 'thinking' || role.status === 'error')) role.status = 'ready'
          }
          sqlite.saveFullStore(parsed)
          setTimeout(() => { try { sqlite.ensureDailyBackup() } catch {} }, 1500).unref?.()
          return parsed
        }
      } catch {}
    }
    const fresh = createInitialStore()
    sqlite.saveFullStore(fresh)
    setTimeout(() => { try { sqlite.ensureDailyBackup() } catch {} }, 1500).unref?.()
    return fresh
  }

  function persist(next = store) {
    if (closed) return
    try {
      sqlite.saveFullStore(next)
    } catch (err) {
      if (!closed) console.warn(`[v3-store] sqlite persist error: ${err?.message || err}`)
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

  function createChat({ name, kind = 'group', roleTemplates, tag = '', contextNote = '' }) {
    const cleanName = String(name || '').trim() || '新群聊'
    const cleanTag = String(tag || '').trim().slice(0, 16)
    const cleanNote = String(contextNote || '').trim().slice(0, 4000)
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
      ...(cleanTag ? { tag: cleanTag } : {}),
      ...(cleanNote ? { contextNote: cleanNote } : {}),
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

  function forkChat(chatId, { upToMessageId = '', name = '' } = {}) {
    const sourceChat = store.chatsById[chatId]
    if (!sourceChat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })

    const activeMsgs = (sourceChat.messageIds || [])
      .map(mid => store.messagesById[mid])
      .filter(m => m && !m.gone && !(m.type === 'assistant' && m.status === 'pending'))
      .sort((a, b) => (a.seq || 0) - (b.seq || 0))

    let slicedMsgs = activeMsgs
    let targetMsg = null
    if (upToMessageId) {
      targetMsg = activeMsgs.find(m => m.id === upToMessageId)
      if (!targetMsg) {
        throw Object.assign(new Error('message_not_found'), { status: 404, code: 'message_not_found' })
      }
      slicedMsgs = activeMsgs.filter(m => (m.seq || 0) <= (targetMsg.seq || 0))
    }

    const now = Date.now()
    const newChatId = `chat-${randomUUID().slice(0, 10)}`
    const baseName = String(sourceChat.name || '星语对话').replace(/\s*·\s*分支(\s*\d+)?$/, '').trim() || '星语对话'
    const cleanName = String(name || '').trim() || `${baseName} · 分支`

    const roleIdMap = new Map()
    const newRoles = []
    ;(sourceChat.roleIds || []).forEach((oldRid, idx) => {
      const srcRole = store.rolesById[oldRid]
      if (!srcRole) return
      const newRid = `${newChatId}-r${idx + 1}-${randomUUID().slice(0, 4)}`
      roleIdMap.set(oldRid, newRid)
      const clonedRole = {
        ...srcRole,
        id: newRid,
        chatId: newChatId,
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      }
      delete clonedRole.lastPromptMessageId
      delete clonedRole.lastError
      store.rolesById[newRid] = clonedRole
      newRoles.push(clonedRole)
    })

    const msgIdMap = new Map()
    for (const m of slicedMsgs) {
      msgIdMap.set(m.id, `msg-${randomUUID().slice(0, 12)}`)
    }

    const newMessageIds = []
    let nextSeq = 1
    for (const srcMsg of slicedMsgs) {
      const newMid = msgIdMap.get(srcMsg.id)
      const remappedTargets = Array.isArray(srcMsg.targetRoleIds)
        ? srcMsg.targetRoleIds.map(rid => roleIdMap.get(rid) || rid)
        : undefined
      let remappedDelivery = undefined
      if (srcMsg.deliveryStatus && typeof srcMsg.deliveryStatus === 'object') {
        remappedDelivery = {}
        for (const [k, v] of Object.entries(srcMsg.deliveryStatus)) {
          remappedDelivery[roleIdMap.get(k) || k] = v
        }
      }
      const remappedRefs = Array.isArray(srcMsg.references)
        ? srcMsg.references.map(ref => ({ ...ref, messageId: msgIdMap.get(ref.messageId) || ref.messageId }))
        : undefined
      const clonedMsg = {
        ...srcMsg,
        id: newMid,
        chatId: newChatId,
        seq: nextSeq++,
        starred: false,
        starredAt: 0,
        ...(srcMsg.roleId ? { roleId: roleIdMap.get(srcMsg.roleId) || srcMsg.roleId } : {}),
        ...(remappedTargets ? { targetRoleIds: remappedTargets } : {}),
        ...(remappedDelivery ? { deliveryStatus: remappedDelivery } : {}),
        ...(srcMsg.sourceMessageId ? { sourceMessageId: msgIdMap.get(srcMsg.sourceMessageId) || srcMsg.sourceMessageId } : {}),
        ...(Array.isArray(srcMsg.sourceMessageIds)
          ? { sourceMessageIds: srcMsg.sourceMessageIds.map(id => msgIdMap.get(id) || id) }
          : {}),
        ...(remappedRefs ? { references: remappedRefs } : {}),
        ...(Array.isArray(srcMsg.attachments)
          ? { attachments: srcMsg.attachments.map(a => ({ ...a, ...(Array.isArray(a.readBy) ? { readBy: [...a.readBy] } : {}) })) }
          : {}),
      }
      store.messagesById[newMid] = clonedMsg
      newMessageIds.push(newMid)
    }

    const newChat = {
      id: newChatId,
      name: cleanName,
      kind: sourceChat.kind || 'group',
      pinned: false,
      ...(sourceChat.tag ? { tag: sourceChat.tag } : {}),
      ...(sourceChat.contextNote ? { contextNote: sourceChat.contextNote } : {}),
      autoTitled: true,
      forkedFromChatId: sourceChat.id,
      forkedFromMessageId: targetMsg?.id || '',
      roleIds: newRoles.map(r => r.id),
      messageIds: newMessageIds,
      nextMessageSeq: nextSeq,
      createdAt: now,
      updatedAt: now,
    }
    store.chatsById[newChatId] = newChat
    const srcIdx = store.chatOrder.indexOf(sourceChat.id)
    if (srcIdx >= 0) store.chatOrder.splice(srcIdx + 1, 0, newChatId)
    else store.chatOrder.push(newChatId)
    store.currentChatId = newChatId
    persist()
    notify(newChatId)
    return {
      ok: true,
      chat: newChat,
      roles: newRoles,
      copiedMessageCount: newMessageIds.length,
      forkedFromChatId: sourceChat.id,
      forkedFromMessageId: targetMsg?.id || '',
    }
  }

  function updateChat(chatId, { name, pinned, tag, contextNote }) {
    const chat = store.chatsById[chatId]
    if (!chat) return null
    if (typeof name === 'string' && name.trim()) chat.name = name.trim()
    if (typeof pinned === 'boolean') chat.pinned = pinned
    if (typeof tag === 'string') {
      const cleanTag = tag.trim().slice(0, 16)
      if (cleanTag) chat.tag = cleanTag
      else delete chat.tag
    }
    if (typeof contextNote === 'string') {
      const cleanNote = contextNote.trim().slice(0, 4000)
      if (cleanNote) chat.contextNote = cleanNote
      else delete chat.contextNote
    }
    chat.updatedAt = Date.now()
    const ord = store.chatOrder.indexOf(chatId)
    sqlite.upsertChatMeta(chat, ord >= 0 ? ord : 0)
    notify(chatId)
    return {
      id: chat.id,
      name: chat.name,
      pinned: Boolean(chat.pinned),
      tag: chat.tag || '',
      contextNote: chat.contextNote || '',
    }
  }

  function deleteChat(chatId) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    if (store.chatOrder.length <= 1) {
      throw Object.assign(new Error('至少需要保留一个对话房间'), { status: 400, code: 'cannot_delete_last_chat' })
    }
    clearChat(chatId)
    for (const rid of (chat.roleIds || [])) delete store.rolesById[rid]
    delete store.chatsById[chatId]
    store.chatOrder = store.chatOrder.filter(id => id !== chatId)
    if (store.currentChatId === chatId) store.currentChatId = store.chatOrder[0] || ''
    sqlite.deleteChatRow(chatId)
    persist()
    notify(chatId)
    return { ok: true, id: chatId, nextChatId: store.currentChatId }
  }

  function editMessage(chatId, messageId, { content, rerun = false }) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    const msg = store.messagesById[messageId]
    if (!msg || msg.chatId !== chatId) {
      throw Object.assign(new Error('message_not_found'), { status: 404, code: 'message_not_found' })
    }
    if (typeof content !== 'string' || !content.trim()) {
      throw Object.assign(new Error('消息内容不能为空'), { status: 400, code: 'invalid_request' })
    }
    msg.content = content.trim()
    msg.editedAt = Date.now()
    chat.updatedAt = msg.editedAt
    sqlite.upsertMessageRow(chat, msg)
    notify(chatId)
    if (rerun && msg.type === 'user' && Array.isArray(msg.targetRoleIds) && msg.targetRoleIds.length) {
      scheduleBatchDispatch(chatId, msg.id, msg.targetRoleIds, msg.clientMode || 'sequential')
    }
    return { ok: true, message: msg }
  }

  function toggleStarMessage(chatId, messageId, starred) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    const msg = store.messagesById[messageId]
    if (!msg || msg.chatId !== chatId || msg.gone) {
      throw Object.assign(new Error('message_not_found'), { status: 404, code: 'message_not_found' })
    }
    const nextStarred = typeof starred === 'boolean' ? starred : !Boolean(msg.starred)
    msg.starred = nextStarred
    msg.starredAt = nextStarred ? Date.now() : 0
    chat.updatedAt = Date.now()
    const rev = sqlite.upsertMessageRow(chat, msg)
    notify(chatId)
    return { ok: true, starred: msg.starred, starredAt: msg.starredAt, message: msg, rev }
  }

  function escapeHtmlText(str = '') {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;')
  }

  function renderExportHtmlBody(raw = '') {
    const src = String(raw || '')
    const codeBlocks = []
    let text = src.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length
      const l = escapeHtmlText((lang || 'code').trim())
      codeBlocks.push(`<div class="code-box"><div class="code-lang">${l}</div><pre><code>${escapeHtmlText(code.replace(/\n$/, ''))}</code></pre></div>`)
      return `@@CODEBLK${idx}@@`
    })
    text = escapeHtmlText(text)
    text = text.replace(/`([^`\n]+)`/g, '<code>$1</code>')
    text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    text = text.replace(/\n/g, '<br>')
    text = text.replace(/@@CODEBLK(\d+)@@/g, (_, i) => codeBlocks[Number(i)] || '')
    return text
  }

  function getChatAnalytics(chatId) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    const roles = (chat.roleIds || []).map(rid => store.rolesById[rid]).filter(Boolean)
    const messages = (chat.messageIds || []).map(mid => store.messagesById[mid]).filter(m => m && !m.gone)
    const activeMsgs = messages.filter(m => !(m.type === 'assistant' && m.status === 'pending'))
    const userMessages = activeMsgs.filter(m => m.type === 'user').length
    const topicCount = activeMsgs.filter(m => m.type === 'topic').length
    const starredMessages = activeMsgs.filter(m => Boolean(m.starred)).length
    const attachmentCount = activeMsgs.reduce((acc, m) => acc + (Array.isArray(m.attachments) ? m.attachments.length : 0), 0)
    const aiMsgs = activeMsgs.filter(m => m.type === 'assistant' && m.status !== 'error')

    const byRole = new Map()
    for (const r of roles) {
      byRole.set(r.id, {
        roleId: r.id,
        roleName: r.name,
        site: r.site || 'chatgpt',
        replies: 0,
        totalChars: 0,
        latencies: [],
        starredReplies: 0,
      })
    }
    for (const m of aiMsgs) {
      const rid = m.roleId || m.roleName || 'ai'
      if (!byRole.has(rid)) {
        byRole.set(rid, {
          roleId: rid,
          roleName: m.roleName || 'AI',
          site: 'chatgpt',
          replies: 0,
          totalChars: 0,
          latencies: [],
          starredReplies: 0,
        })
      }
      const stat = byRole.get(rid)
      stat.replies += 1
      const chars = typeof m.charCount === 'number' ? m.charCount : String(m.content || '').length
      stat.totalChars += chars
      if (typeof m.elapsedMs === 'number' && m.elapsedMs > 0) stat.latencies.push(m.elapsedMs)
      if (m.starred) stat.starredReplies += 1
    }

    const totalAiReplies = aiMsgs.length
    const roleStats = [...byRole.values()].map(s => {
      const avgElapsedMs = s.latencies.length ? Math.round(s.latencies.reduce((a, b) => a + b, 0) / s.latencies.length) : 0
      const minElapsedMs = s.latencies.length ? Math.min(...s.latencies) : 0
      return {
        roleId: s.roleId,
        roleName: s.roleName,
        site: s.site,
        replies: s.replies,
        totalChars: s.totalChars,
        avgChars: s.replies ? Math.round(s.totalChars / s.replies) : 0,
        avgElapsedMs,
        minElapsedMs,
        starredReplies: s.starredReplies,
        sharePct: totalAiReplies > 0 ? Math.round((s.replies / totalAiReplies) * 100) : 0,
      }
    }).sort((a, b) => b.replies - a.replies || b.totalChars - a.totalChars)

    const withLatency = roleStats.filter(r => r.avgElapsedMs > 0)
    const fastestRole = withLatency.length
      ? [...withLatency].sort((a, b) => a.avgElapsedMs - b.avgElapsedMs)[0]
      : null
    const mostVerboseRole = roleStats.find(r => r.totalChars > 0)
      ? [...roleStats].sort((a, b) => b.totalChars - a.totalChars)[0]
      : null

    return {
      chatId: chat.id,
      chatName: chat.name || chat.id,
      tag: chat.tag || '',
      totalMessages: activeMsgs.length,
      userMessages,
      assistantMessages: aiMsgs.length,
      starredMessages,
      attachmentCount,
      topicCount,
      roles: roleStats,
      fastestRole: fastestRole ? { roleId: fastestRole.roleId, roleName: fastestRole.roleName, avgElapsedMs: fastestRole.avgElapsedMs } : null,
      mostVerboseRole: mostVerboseRole ? { roleId: mostVerboseRole.roleId, roleName: mostVerboseRole.roleName, totalChars: mostVerboseRole.totalChars } : null,
    }
  }

  function exportChat(chatId, format = 'md') {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    const roles = (chat.roleIds || []).map(rid => store.rolesById[rid]).filter(Boolean)
    const messages = (chat.messageIds || []).map(mid => store.messagesById[mid]).filter(Boolean)
    if (format === 'json') {
      return {
        mimeType: 'application/json; charset=utf-8',
        fileName: `${chat.name || chat.id}.json`,
        body: JSON.stringify({
          exportedAt: new Date().toISOString(),
          version: 3,
          chat: { id: chat.id, name: chat.name, kind: chat.kind, pinned: Boolean(chat.pinned), ...(chat.tag ? { tag: chat.tag } : {}), ...(chat.contextNote ? { contextNote: chat.contextNote } : {}) },
          roles: roles.map(r => ({
            id: r.id,
            name: r.name,
            site: r.site,
            backendMode: r.backendMode,
            ...(r.systemPrompt ? { systemPrompt: r.systemPrompt } : {}),
          })),
          messages: messages.map(m => ({
            id: m.id,
            seq: m.seq,
            type: m.type,
            ...(m.roleId ? { roleId: m.roleId } : {}),
            roleName: m.roleName || (m.type === 'user' ? '我' : '系统'),
            content: m.content,
            createdAt: m.createdAt,
            ...(m.editedAt ? { editedAt: m.editedAt } : {}),
            ...(m.provider ? { provider: m.provider } : {}),
            ...(m.model ? { model: m.model } : {}),
            ...(typeof m.elapsedMs === 'number' ? { elapsedMs: m.elapsedMs } : {}),
            ...(typeof m.charCount === 'number' ? { charCount: m.charCount } : {}),
            ...(m.starred && { starred: true, starredAt: m.starredAt || 0 }),
            attachments: (m.attachments || []).map(a => ({ id: a.id, type: a.type, fileName: a.fileName, size: a.size, readBy: a.readBy || [] })),
          })),
        }, null, 2),
      }
    }
    if (format === 'html') {
      const analytics = getChatAnalytics(chatId)
      const topics = []
      const bodyParts = []
      let topicIdx = 0
      for (const m of messages) {
        if (m.gone) continue
        if (m.type === 'assistant' && m.status === 'pending') continue
        if (m.type === 'topic') {
          topicIdx += 1
          const anchor = `topic-${topicIdx}`
          const label = m.content || '新话题'
          topics.push({ anchor, label })
          bodyParts.push(`<div class="topic-divider" id="${anchor}"><span>✦ ${escapeHtmlText(label)}</span></div>`)
          continue
        }
        const isUser = m.type === 'user'
        const who = isUser ? '我' : (m.roleName || 'AI')
        const ts = m.createdAt ? new Date(m.createdAt).toLocaleString('zh-CN') : ''
        const metaBadges = []
        if (!isUser && typeof m.elapsedMs === 'number' && m.elapsedMs > 0) {
          metaBadges.push(m.elapsedMs >= 1000 ? `${(m.elapsedMs / 1000).toFixed(1)}s` : `${m.elapsedMs}ms`)
        }
        const chars = typeof m.charCount === 'number' ? m.charCount : (!isUser && m.content ? String(m.content).length : 0)
        if (!isUser && chars > 0) metaBadges.push(`${chars} 字`)
        const attsHtml = (m.attachments || []).length
          ? `<div class="atts">${m.attachments.map(a => `<span class="att-pill">📎 ${escapeHtmlText(a.fileName || a.id)}</span>`).join('')}</div>`
          : ''
        bodyParts.push(`
          <article class="msg ${isUser ? 'user' : 'ai'}${m.starred ? ' starred' : ''}">
            <div class="msg-head">
              <strong>${escapeHtmlText(who)}</strong>
              ${m.starred ? '<span class="star-pill">★ 已收藏</span>' : ''}
              ${metaBadges.length ? `<span class="metric-pill">${escapeHtmlText(metaBadges.join(' · '))}</span>` : ''}
              <time>${escapeHtmlText(ts)}</time>
            </div>
            <div class="msg-body">${renderExportHtmlBody(m.content || '')}${attsHtml}</div>
          </article>`)
      }
      const tocHtml = topics.length
        ? `<nav class="toc"><span>话题索引：</span>${topics.map(t => `<a href="#${t.anchor}">✦ ${escapeHtmlText(t.label)}</a>`).join('')}</nav>`
        : ''
      const noteHtml = chat.contextNote
        ? `<div class="toc" style="display:block;white-space:pre-wrap"><strong>📌 本群置顶项目背景：</strong><br>${escapeHtmlText(chat.contextNote)}</div>`
        : ''
      const htmlDoc = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtmlText(chat.name || '星语对话')} · 星语 v3 归档</title>
<style>
:root{--bg:#f4f7f6;--card:#ffffff;--soft:#edf3f2;--text:#182423;--muted:#5c706d;--border:#d4e2e0;--accent:#2c7a73;--user:#2c7a73;--user-txt:#fff;}
@media (prefers-color-scheme:dark){:root{--bg:#0f1616;--card:#162020;--soft:#1c2929;--text:#e6f0ef;--muted:#8fa7a4;--border:#273938;--accent:#4ec4b5;--user:#235c56;--user-txt:#effaf8;}}
*{box-sizing:border-box}body{margin:0;padding:28px 16px 56px;background:var(--bg);color:var(--text);font:14px/1.68 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.wrap{max-width:860px;margin:0 auto}header{padding:20px 22px;border-radius:16px;background:var(--card);border:1px solid var(--border);margin-bottom:18px}
h1{margin:0 0 8px;font-size:21px;color:var(--accent)}.sub{font-size:12.5px;color:var(--muted);display:flex;flex-wrap:wrap;gap:12px}
.toc{margin-top:12px;padding-top:10px;border-top:1px dashed var(--border);display:flex;gap:8px;flex-wrap:wrap;font-size:12px;align-items:center}
.toc a{color:var(--accent);text-decoration:none;background:var(--soft);padding:2px 9px;border-radius:999px}
.topic-divider{text-align:center;margin:22px 0;position:relative}.topic-divider span{background:var(--soft);border:1px dashed var(--border);padding:3px 14px;border-radius:999px;font-size:12px;color:var(--muted)}
.msg{margin:12px 0;padding:14px 16px;border-radius:14px;background:var(--card);border:1px solid var(--border)}
.msg.user{background:var(--user);color:var(--user-txt);border-color:transparent;margin-left:8%}.msg.ai{margin-right:4%}
.msg.starred{box-shadow:0 0 0 2px rgba(245,158,11,.35)}
.msg-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;margin-bottom:6px;opacity:.92}.msg-head time{margin-left:auto;opacity:.75}
.star-pill{background:rgba(245,158,11,.18);color:#d97706;padding:0 7px;border-radius:999px;font-size:11px;font-weight:600}
.metric-pill{background:var(--soft);color:var(--muted);padding:0 7px;border-radius:999px;font-size:11px}
.code-box{margin:8px 0;border-radius:10px;overflow:hidden;border:1px solid var(--border);background:var(--soft)}
.code-lang{padding:4px 10px;font-size:11px;color:var(--muted);border-bottom:1px solid var(--border)}
pre{margin:0;padding:10px 12px;overflow-x:auto;font:12.5px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}
.atts{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.att-pill{font-size:11.5px;padding:2px 8px;border-radius:8px;background:var(--soft);color:var(--text)}
@media print{body{background:#fff;padding:0}.msg{break-inside:avoid}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>✦ ${escapeHtmlText(chat.name || '星语对话')}</h1>
    <div class="sub">
      <span>导出时间：${escapeHtmlText(new Date().toLocaleString('zh-CN'))}</span>
      <span>消息总数：${analytics.totalMessages} 条（提问 ${analytics.userMessages} / AI 回复 ${analytics.assistantMessages}）</span>
      <span>收藏：${analytics.starredMessages} 条</span>
      <span>成员：${escapeHtmlText(roles.map(r => r.name).join('、') || '我')}</span>
    </div>
    ${tocHtml}
    ${noteHtml}
  </header>
  <main>${bodyParts.join('\n')}</main>
</div>
</body>
</html>`
      return {
        mimeType: 'text/html; charset=utf-8',
        fileName: `${chat.name || chat.id}.html`,
        body: htmlDoc,
      }
    }
    const lines = [
      `# ${chat.name || '星语对话'}`,
      '',
      `> 导出时间：${new Date().toLocaleString('zh-CN')} · 成员：${roles.map(r => r.name).join('、') || '我'}`,
      '',
    ]
    for (const m of messages) {
      if (m.type === 'topic') {
        lines.push('---', `### ✦ ${m.content || '新话题'}`, '')
        continue
      }
      if (m.type === 'assistant' && m.status === 'pending') continue
      const who = m.type === 'user' ? '我' : (m.roleName || 'AI')
      const ts = m.createdAt ? new Date(m.createdAt).toLocaleString('zh-CN') : ''
      const atts = (m.attachments || []).map(a => `[附件: ${a.fileName || a.id}]`).join(' ')
      const starMark = m.starred ? ' ⭐' : ''
      lines.push(`**${who}**${starMark} _(${ts})_`, '', String(m.content || '').trim() || atts)
      if (atts && String(m.content || '').trim()) lines.push('', `_${atts}_`)
      lines.push('')
    }
    return {
      mimeType: 'text/markdown; charset=utf-8',
      fileName: `${chat.name || chat.id}.md`,
      body: lines.join('\n'),
    }
  }

  function importChat(payload, { nameOverride = '' } = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw Object.assign(new Error('导入内容必须为有效的 JSON 对象'), { status: 400, code: 'invalid_import_payload' })
    }
    const rawMessages = payload.messages
    if (!Array.isArray(rawMessages)) {
      throw Object.assign(new Error('缺少 messages 数组，请导入星语 v3 导出的会话 JSON 文件'), { status: 400, code: 'invalid_import_payload' })
    }
    if (rawMessages.length > 10_000) {
      throw Object.assign(new Error('单次导入消息数超过上限（10,000 条）'), { status: 400, code: 'invalid_import_payload' })
    }
    const now = Date.now()
    const newChatId = `chat-${randomUUID().slice(0, 10)}`
    const rawName = String(nameOverride || payload.chat?.name || payload.name || '导入对话').trim()
    const cleanName = (rawName || '导入对话').slice(0, 80)
    const kind = payload.chat?.kind === 'dm' ? 'dm' : 'group'
    const detected = detectLocalClis()

    const roleIdMap = new Map()
    const roleByName = new Map()
    const newRoles = []
    if (Array.isArray(payload.roles) && payload.roles.length > 0 && payload.roles.length <= 24) {
      payload.roles.forEach((tpl, idx) => {
        if (!tpl || typeof tpl !== 'object') return
        const site = ALLOWED_SITES.has(tpl.site) ? tpl.site : 'chatgpt'
        const defaults = PROVIDER_DEFAULTS[site] || PROVIDER_DEFAULTS.chatgpt
        const recCli = detected.providers[site]?.recommendedCli || defaults.cliCommand || ''
        const newRid = `${newChatId}-r${idx + 1}-${randomUUID().slice(0, 4)}`
        const roleName = String(tpl.name || defaults.label).trim().slice(0, 40) || defaults.label
        const roleObj = {
          id: newRid,
          chatId: newChatId,
          name: roleName,
          site,
          chatSite: site,
          backendMode: ALLOWED_MODES.has(tpl.backendMode) ? tpl.backendMode : (detected.providers[site]?.available ? 'cli' : 'api'),
          cliCommand: recCli,
          cliModel: defaults.cliModel || '',
          cliArgs: '',
          apiBaseUrl: defaults.apiBaseUrl,
          apiKey: '', // Never import plaintext API keys from external JSON
          apiModel: defaults.apiModel,
          systemPrompt: typeof tpl.systemPrompt === 'string' ? tpl.systemPrompt.slice(0, 4000) : '',
          promptMode: 'relay',
          siteBinding: null,
          status: 'ready',
          createdAt: now,
          updatedAt: now,
        }
        store.rolesById[newRid] = roleObj
        newRoles.push(roleObj)
        if (typeof tpl.id === 'string' && tpl.id) roleIdMap.set(tpl.id, newRid)
        if (!roleByName.has(roleName)) roleByName.set(roleName, newRid)
      })
    }
    if (!newRoles.length) {
      const defaults = createDefaultRoles(newChatId, detected)
      for (const r of defaults) {
        store.rolesById[r.id] = r
        newRoles.push(r)
        if (!roleByName.has(r.name)) roleByName.set(r.name, r.id)
      }
    }

    const allowedTypes = new Set(['user', 'assistant', 'topic', 'system'])
    const sortedInput = [...rawMessages]
      .filter(m => m && typeof m === 'object' && !Array.isArray(m))
      .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))
    if (sortedInput.length !== rawMessages.length) {
      throw Object.assign(new Error('messages 数组中存在无效的消息条目'), { status: 400, code: 'invalid_import_payload' })
    }

    const newMessageIds = []
    let nextSeq = 1
    let starredCount = 0
    for (const item of sortedInput) {
      const type = allowedTypes.has(item.type) ? item.type : 'user'
      const content = typeof item.content === 'string' ? item.content : String(item.content ?? '')
      const msgId = `msg-${randomUUID().slice(0, 12)}`
      const mappedRoleId = type === 'assistant'
        ? (roleIdMap.get(item.roleId) || roleByName.get(String(item.roleName || '').trim()) || newRoles[0]?.id || null)
        : null
      const isStarred = Boolean(item.starred)
      if (isStarred) starredCount += 1
      const createdAt = Number.isFinite(Number(item.createdAt)) && Number(item.createdAt) > 0 ? Number(item.createdAt) : now
      const msgObj = {
        id: msgId,
        chatId: newChatId,
        seq: nextSeq++,
        type,
        content,
        status: 'received',
        createdAt,
        ...(mappedRoleId ? { roleId: mappedRoleId } : {}),
        ...(type === 'assistant' ? { roleName: String(item.roleName || 'AI').slice(0, 40) } : {}),
        ...(Number.isFinite(Number(item.editedAt)) && Number(item.editedAt) > 0 ? { editedAt: Number(item.editedAt) } : {}),
        ...(typeof item.provider === 'string' && item.provider ? { provider: item.provider.slice(0, 60) } : {}),
        ...(typeof item.model === 'string' && item.model ? { model: item.model.slice(0, 80) } : {}),
        ...(Number.isFinite(Number(item.elapsedMs)) && Number(item.elapsedMs) > 0 ? { elapsedMs: Number(item.elapsedMs) } : {}),
        ...(Number.isFinite(Number(item.charCount)) && Number(item.charCount) >= 0 ? { charCount: Number(item.charCount) } : {}),
        ...(isStarred ? { starred: true, starredAt: Number(item.starredAt) || createdAt } : {}),
      }
      store.messagesById[msgId] = msgObj
      newMessageIds.push(msgId)
    }

    const chatObj = {
      id: newChatId,
      name: cleanName,
      kind,
      pinned: Boolean(payload.chat?.pinned),
      autoTitled: true,
      roleIds: newRoles.map(r => r.id),
      messageIds: newMessageIds,
      nextMessageSeq: nextSeq,
      createdAt: now,
      updatedAt: now,
    }
    store.chatsById[newChatId] = chatObj
    store.chatOrder.push(newChatId)
    store.currentChatId = newChatId
    persist()
    notify(newChatId)
    return {
      ok: true,
      id: newChatId,
      name: cleanName,
      importedMessageCount: newMessageIds.length,
      importedRoleCount: newRoles.length,
      starredCount,
      chat: chatObj,
    }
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

  function deleteRole(chatId, roleId) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    if (!chat.roleIds.includes(roleId)) throw Object.assign(new Error('role_not_found'), { status: 404, code: 'role_not_found' })
    if (chat.roleIds.length <= 1) {
      throw Object.assign(new Error('群聊至少需要保留一位 AI 角色'), { status: 400, code: 'cannot_delete_last_role' })
    }
    resetRole(chatId, roleId)
    chat.roleIds = chat.roleIds.filter(id => id !== roleId)
    delete store.rolesById[roleId]
    chat.updatedAt = Date.now()
    persist()
    notify(chatId)
    return { ok: true, id: roleId, chatId }
  }

  function stopChat(chatId) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    let stoppedCount = 0
    const pending = pendingBatches.get(chatId)
    if (pending) {
      clearTimeout(pending.timer)
      pendingBatches.delete(chatId)
      stoppedCount++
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
      if (active && !active.superseded) {
        active.superseded = true
        stoppedCount++
        if (active.replyId && store.messagesById[active.replyId]?.status !== 'received') {
          chat.messageIds = chat.messageIds.filter(mid => mid !== active.replyId)
          delete store.messagesById[active.replyId]
        }
        try { active.controller?.abort() } catch {}
      }
      const role = store.rolesById[roleId]
      if (role && role.status === 'thinking') {
        role.status = 'ready'
        delete role.lastPromptMessageId
        role.updatedAt = Date.now()
      }
    }
    chat.updatedAt = Date.now()
    persist()
    notify(chatId)
    return { ok: true, chatId, stoppedCount }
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

  function saveUploadedAttachments(images = [], files = [], chatId = '') {
    const out = []
    for (const img of (images || [])) {
      const id = `att-${randomUUID().slice(0, 12)}`
      const buffer = Buffer.from(img.dataBase64, 'base64')
      const fileName = img.name || `${id}.png`
      memoryAttachments.set(id, { type: 'image', mimeType: img.mimeType, fileName, size: buffer.length, buffer })
      let diskPath = ''
      if (attachmentsDir) {
        try {
          mkdirSync(attachmentsDir, { recursive: true })
          diskPath = join(attachmentsDir, `${id}.bin`)
          writeFileSync(diskPath, buffer)
          writeFileSync(join(attachmentsDir, `${id}.json`), JSON.stringify({ type: 'image', mimeType: img.mimeType, fileName, size: buffer.length }), 'utf8')
        } catch {}
      }
      sqlite.registerAttachmentRecord({ id, chatId, type: 'image', mimeType: img.mimeType, fileName, size: buffer.length, diskPath })
      out.push({ id, type: 'image', status: 'ready', mimeType: img.mimeType, fileName, size: buffer.length, readBy: [] })
    }
    for (const file of (files || [])) {
      const id = `att-${randomUUID().slice(0, 12)}`
      const buffer = Buffer.from(file.dataBase64 || '', 'base64')
      const fileName = file.name || `${id}.bin`
      const mimeType = file.mimeType || 'application/octet-stream'
      memoryAttachments.set(id, { type: 'file', mimeType, fileName, size: buffer.length, buffer })
      let diskPath = ''
      if (attachmentsDir) {
        try {
          mkdirSync(attachmentsDir, { recursive: true })
          diskPath = join(attachmentsDir, `${id}.bin`)
          writeFileSync(diskPath, buffer)
          writeFileSync(join(attachmentsDir, `${id}.json`), JSON.stringify({ type: 'file', mimeType, fileName, size: buffer.length }), 'utf8')
        } catch {}
      }
      sqlite.registerAttachmentRecord({ id, chatId, type: 'file', mimeType, fileName, size: buffer.length, diskPath })
      out.push({ id, type: 'file', status: 'ready', mimeType, fileName, size: buffer.length, readBy: [] })
    }
    return out
  }

  function registerExternalAttachment(meta, buffer = null) {
    if (!meta?.id) return null
    if (buffer) {
      memoryAttachments.set(meta.id, {
        type: meta.type || 'file',
        mimeType: meta.mimeType || 'application/octet-stream',
        fileName: meta.fileName || `${meta.id}.bin`,
        size: buffer.length,
        buffer,
      })
    }
    sqlite.registerAttachmentRecord({
      id: meta.id,
      chatId: meta.chatId || '',
      sha256: meta.sha256 || '',
      type: meta.type || 'file',
      mimeType: meta.mimeType || 'application/octet-stream',
      fileName: meta.fileName || `${meta.id}.bin`,
      size: Number(meta.size) || buffer?.length || 0,
      diskPath: meta.diskPath || '',
    })
    return meta
  }

  function getAttachment(attachmentId) {
    const readBy = sqlite.getAttachmentReadBy(attachmentId)
    const mem = memoryAttachments.get(attachmentId)
    if (mem) return { ...mem, readBy }
    if (attachmentsDir) {
      const binPath = join(attachmentsDir, `${attachmentId}.bin`)
      const metaPath = join(attachmentsDir, `${attachmentId}.json`)
      if (existsSync(binPath) && existsSync(metaPath)) {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
        const buffer = readFileSync(binPath)
        return { ...meta, buffer, readBy }
      }
    }
    return null
  }

  function insertTopicDivider(chatId, label = '新话题') {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    const now = Date.now()
    const message = {
      id: `msg-${randomUUID().slice(0, 12)}`,
      chatId,
      seq: chat.nextMessageSeq++,
      type: 'topic',
      content: String(label || '新话题').trim().slice(0, 60) || '新话题',
      status: 'received',
      createdAt: now,
    }
    store.messagesById[message.id] = message
    chat.messageIds.push(message.id)
    chat.updatedAt = now
    sqlite.upsertMessageRow(chat, message)
    notify(chatId)
    return message
  }

  function postMessage({ chatId, clientMessageId, text, targetRoleIds = [], replyToMessageId, mode = 'sequential', images, files, attachmentIds = [] }) {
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

    const attachments = saveUploadedAttachments(images, files, chatId)
    if (Array.isArray(attachmentIds) && attachmentIds.length) {
      for (const aid of attachmentIds) {
        if (typeof aid !== 'string' || !aid.trim()) continue
        const loaded = getAttachment(aid.trim())
        if (!loaded) continue
        attachments.push({
          id: aid.trim(),
          type: loaded.type || 'file',
          status: 'ready',
          mimeType: loaded.mimeType || 'application/octet-stream',
          fileName: loaded.fileName || `${aid.trim()}.bin`,
          size: loaded.size ?? loaded.buffer?.length ?? 0,
          readBy: loaded.readBy || [],
        })
      }
    }
    const cleanTargets = Array.isArray(targetRoleIds) ? [...targetRoleIds] : []
    const now = Date.now()
    const deliveryStatus = {}
    for (const rid of cleanTargets) deliveryStatus[rid] = 'pending'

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
      targetRoleIds: cleanTargets,
      deliveryStatus,
      ...(replyToMessageId ? { references: [{ messageId: replyToMessageId }] } : {}),
      ...(attachments.length ? { attachments } : {}),
    }

    store.messagesById[message.id] = message
    chat.messageIds.push(message.id)
    chat.updatedAt = now
    sqlite.upsertMessageRow(chat, message)
    notify(chatId)

    // v3 Memo mode: when targetRoleIds is empty, save user note without invoking any AI!
    if (cleanTargets.length > 0) {
      scheduleBatchDispatch(chatId, message.id, cleanTargets, mode)
    }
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
      charCount: cleanText.length,
    }
    store.messagesById[msg.id] = msg
    chat.messageIds.push(msg.id)
    chat.updatedAt = now
    sqlite.upsertMessageRow(chat, msg)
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
      const chat = store.chatsById[chatId]
      if (chat && userMessage) sqlite.upsertMessageRow(chat, userMessage)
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
        const hasWaiters = dispatchEntry.pendingRoles.size > 0
        await executeRoleReply(chatId, ids, roleId, { hasWaiters })
      }
    } finally {
      set.delete(dispatchEntry)
      if (set.size === 0) activeDispatches.delete(chatId)
    }
  }

  function executeRoleReply(chatId, userMessageIds, roleId, execOpts = {}) {
    const ids = Array.isArray(userMessageIds) ? userMessageIds : [userMessageIds]
    const runKey = `${chatId}:${roleId}`
    const epoch = roleEpochs.get(runKey) || 0
    const prev = roleQueues.get(runKey) || Promise.resolve()
    const next = prev.catch(() => {}).then(async () => {
      if ((roleEpochs.get(runKey) || 0) !== epoch) return
      await runRoleReplyNow(chatId, ids, roleId, epoch, execOpts)
    })
    roleQueues.set(runKey, next)
    next.finally(() => {
      if (roleQueues.get(runKey) === next) roleQueues.delete(runKey)
    })
    return next
  }

  async function runRoleReplyNow(chatId, userMessageIds, roleId, epoch, execOpts = {}) {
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

    const startedAtMs = Date.now()
    const replyMessage = {
      id: replyId,
      chatId,
      seq: chat.nextMessageSeq++,
      type: 'assistant',
      content: '',
      status: 'pending',
      createdAt: startedAtMs,
      roleId: role.id,
      roleName: role.name,
      sourceMessageId: userMessage.id,
      ...(batchMessages.length > 1 ? { sourceMessageIds: batchMessages.map(m => m.id) } : {}),
      backendMode: role.backendMode,
    }
    store.messagesById[replyId] = replyMessage
    chat.messageIds.push(replyId)
    if (!closed) {
      try { sqlite.upsertMessageRow(chat, replyMessage) } catch {}
    }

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

    const contextNotePrefix = chat.contextNote && String(chat.contextNote).trim()
      ? `【本群共享项目背景 / 置顶便签（所有 AI 角色均须遵循）】\n${String(chat.contextNote).trim()}\n\n`
      : ''
    let effectivePrompt = contextNotePrefix + prompt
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
          hasWaiters: Boolean(execOpts.hasWaiters),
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
          hasWaiters: Boolean(execOpts.hasWaiters),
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
      replyMessage.elapsedMs = Math.max(1, Date.now() - startedAtMs)
      replyMessage.charCount = String(replyMessage.content || '').length
      // v3: Record AI attachment read receipts (inspired by Qushui)
      if (seenAttIds.size > 0) {
        const readIds = [...seenAttIds]
        sqlite.markAttachmentsReadBy(readIds, role.name)
        const stampMsgs = [replyToMessage, ...batchMessages].filter(Boolean)
        for (const m of stampMsgs) {
          for (const att of (m.attachments || [])) {
            if (!seenAttIds.has(att.id)) continue
            att.readBy = Array.isArray(att.readBy) ? att.readBy : []
            if (!att.readBy.includes(role.name)) att.readBy.push(role.name)
          }
        }
      }
      // v3: Auto-title generic newly created chats on first successful reply
      const genericTitles = new Set(['新群聊', '新对话', '未命名群聊', 'New Chat'])
      if (!chat.autoTitled && genericTitles.has(chat.name)) {
        const firstUser = chat.messageIds.map(id => store.messagesById[id]).find(m => m?.type === 'user' && String(m.content || '').trim())
        if (firstUser) {
          const cleaned = String(firstUser.content)
            .replace(/https?:\/\/\S+/g, '')
            .replace(/[\r\n\t#>*`]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
          if (cleaned.length >= 2) {
            chat.name = cleaned.length > 16 ? `${cleaned.slice(0, 16)}…` : cleaned
            chat.autoTitled = true
          }
        }
      }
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
      const msg = formatFriendlyError(error, role.name)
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

    const deletedAt = Date.now()
    chat.messageIds = chat.messageIds.filter(mid => mid !== messageId)
    delete store.messagesById[messageId]
    chat.updatedAt = deletedAt
    persist()
    // v3: Soft-delete tombstone in SQLite so the user has a 30-minute undo window!
    sqlite.markTombstones(removedIds, deletedAt)
    notify(chatId)
    return { ok: true, id: messageId, chatId, removedIds, undoUntil: deletedAt + sqlite.TOMBSTONE_TTL_MS }
  }

  function restoreMessage(chatId, messageId) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    const restored = sqlite.restoreTombstone(chatId, messageId)
    if (!restored?.message) {
      throw Object.assign(new Error('该消息已超过 30 分钟撤销期或不存在'), { status: 404, code: 'restore_expired_or_not_found' })
    }
    const msg = restored.message
    store.messagesById[msg.id] = msg
    if (!chat.messageIds.includes(msg.id)) {
      chat.messageIds.push(msg.id)
      chat.messageIds.sort((a, b) => (store.messagesById[a]?.seq ?? 0) - (store.messagesById[b]?.seq ?? 0))
    }
    chat.updatedAt = Date.now()
    persist()
    notify(chatId)
    return { ok: true, message: msg, rev: restored.rev }
  }

  function batchOperateMessages(chatId, { action, messageIds = [] } = {}) {
    const chat = store.chatsById[chatId]
    if (!chat) throw Object.assign(new Error('chat_not_found'), { status: 404, code: 'chat_not_found' })
    const validActions = new Set(['star', 'unstar', 'delete', 'restore'])
    if (!validActions.has(action)) {
      throw Object.assign(new Error('invalid_batch_action'), { status: 400, code: 'invalid_batch_action' })
    }
    const ids = [...new Set((Array.isArray(messageIds) ? messageIds : []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()))].slice(0, 200)
    if (!ids.length) {
      throw Object.assign(new Error('empty_message_ids'), { status: 400, code: 'empty_message_ids' })
    }
    const now = Date.now()
    if (action === 'star' || action === 'unstar') {
      const nextStarred = action === 'star'
      const affectedIds = []
      const updatedMessages = []
      let rev = sqlite.getRev()
      for (const mid of ids) {
        const msg = store.messagesById[mid]
        if (!msg || msg.chatId !== chatId || msg.gone) continue
        msg.starred = nextStarred
        msg.starredAt = nextStarred ? now : 0
        rev = sqlite.upsertMessageRow(chat, msg)
        affectedIds.push(mid)
        updatedMessages.push(msg)
      }
      if (affectedIds.length) {
        chat.updatedAt = now
        notify(chatId)
      }
      return { ok: true, action, affectedIds, updatedMessages, rev }
    }
    if (action === 'delete') {
      const idSet = new Set(ids)
      const existingIds = ids.filter(mid => store.messagesById[mid] && store.messagesById[mid].chatId === chatId)
      if (!existingIds.length) {
        return { ok: true, action: 'delete', affectedIds: [], removedIds: [], undoUntil: now + sqlite.TOMBSTONE_TTL_MS, rev: sqlite.getRev() }
      }
      const removedIds = [...existingIds]
      for (const roleId of chat.roleIds) {
        const runKey = `${chatId}:${roleId}`
        const active = activeRuns.get(runKey)
        if (!active || active.superseded) continue
        const hitUser = Array.isArray(active.messageIds) && active.messageIds.some(mid => idSet.has(mid))
        const hitReply = active.replyId && idSet.has(active.replyId)
        if (hitUser || hitReply) {
          active.superseded = true
          if (active.replyId && store.messagesById[active.replyId]?.status !== 'received' && !removedIds.includes(active.replyId)) {
            removedIds.push(active.replyId)
          }
          const role = store.rolesById[roleId]
          if (role) {
            role.status = 'ready'
            delete role.lastPromptMessageId
            role.updatedAt = now
          }
          try { active.controller.abort() } catch {}
        }
      }
      const removeSet = new Set(removedIds)
      chat.messageIds = chat.messageIds.filter(mid => !removeSet.has(mid))
      for (const rid of removedIds) delete store.messagesById[rid]
      chat.updatedAt = now
      persist()
      const rev = sqlite.markTombstones(removedIds, now)
      notify(chatId)
      return { ok: true, action: 'delete', affectedIds: existingIds, removedIds, undoUntil: now + sqlite.TOMBSTONE_TTL_MS, rev }
    }
    // action === 'restore'
    const affectedIds = []
    const restoredMessages = []
    let rev = sqlite.getRev()
    for (const mid of ids) {
      const res = sqlite.restoreTombstone(chatId, mid)
      if (!res?.message) continue
      const msg = res.message
      store.messagesById[msg.id] = msg
      if (!chat.messageIds.includes(msg.id)) chat.messageIds.push(msg.id)
      affectedIds.push(msg.id)
      restoredMessages.push(msg)
      rev = res.rev
    }
    if (affectedIds.length) {
      chat.messageIds.sort((a, b) => (store.messagesById[a]?.seq ?? 0) - (store.messagesById[b]?.seq ?? 0))
      chat.updatedAt = now
      persist()
      notify(chatId)
    }
    return { ok: true, action: 'restore', affectedIds, restoredMessages, rev }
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
      const runKeyCheck = `${chatId}:${roleId}`
      const activeCheck = activeRuns.get(runKeyCheck)
      const queuedCheck = queuedRetrySources.get(runKeyCheck)
      if ((activeCheck && !activeCheck.superseded) || (queuedCheck && queuedCheck.size > 0)) {
        return { messageId: sourceId || '', deduplicated: true }
      }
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

  if (autoResumeInterrupted && pendingResumes.length) {
    const queue = [...pendingResumes]
    pendingResumes = []
    setTimeout(() => {
      if (closed) return
      for (const item of queue) {
        try { retryRole(item.chatId, item.roleId, item.sourceMessageId) } catch {}
      }
    }, 60).unref?.()
  }

  function close() {
    closed = true
    for (const batch of pendingBatches.values()) clearTimeout(batch.timer)
    pendingBatches.clear()
    for (const run of activeRuns.values()) {
      run.superseded = true
      try { run.controller.abort() } catch {}
    }
    activeRuns.clear()
    sqlite.close()
  }

  return {
    getStore,
    onChange,
    decorateRole,
    getBackendOverride,
    setBackendOverride,
    createChat,
    forkChat,
    updateChat,
    deleteChat,
    addRole,
    updateRole,
    deleteRole,
    stopChat,
    clearChat,
    resetRole,
    getAttachment,
    registerExternalAttachment,
    insertTopicDivider,
    postMessage,
    editMessage,
    toggleStarMessage,
    deleteMessage,
    restoreMessage,
    batchOperateMessages,
    postLiveUpdate,
    consumeLiveInbox,
    exportChat,
    getChatAnalytics,
    importChat,
    retryRole,
    executeRoleReply,
    searchMessages: (q, opts) => sqlite.searchMessages(q, opts),
    listBookmarks: (opts) => sqlite.listBookmarks(opts),
    listPromptTemplates: () => sqlite.listPromptTemplates(),
    upsertPromptTemplate: (tpl) => sqlite.upsertPromptTemplate(tpl),
    deletePromptTemplate: (id) => sqlite.deletePromptTemplate(id),
    getSyncDelta: (sinceRev) => sqlite.getDeltaSince(sinceRev),
    getRev: () => sqlite.getRev(),
    createBackup: (tag) => sqlite.createHotBackup(tag),
    getStorageStats: () => sqlite.stats(),
    auditStorage: () => sqlite.auditStorage({ attachmentsDir }),
    cleanupStorage: (opts = {}) => {
      const res = sqlite.cleanupStorage({ ...opts, attachmentsDir })
      for (const aid of (res.removedOrphanIds || [])) {
        memoryAttachments.delete(aid)
      }
      return res
    },
    close,
  }
}
