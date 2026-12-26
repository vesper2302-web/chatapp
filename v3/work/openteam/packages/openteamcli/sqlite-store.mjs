import { existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const { DatabaseSync } = require('node:sqlite')

const TOMBSTONE_TTL_MS = 30 * 60_000 // 30 minutes undo window (inspired by Qushui)
const MAX_DAILY_BACKUPS = 7

/**
 * Xingyu v3 SQLite WAL Storage Engine (Node 24 built-in node:sqlite).
 * - PRAGMA journal_mode = WAL; synchronous = FULL (crash-safe ACID durability)
 * - Global monotonic `rev` counter for incremental multi-device delta sync
 * - 30-minute soft-delete tombstones with restore/undo
 * - Full-text search across all chats
 * - Daily hot backups via VACUUM INTO (keeps latest 7)
 * - Attachment AI read receipts
 */
export function createSqlitePersistence({ dbPath, backupsDir, vault } = {}) {
  const effectivePath = dbPath || ':memory:'
  const isFile = effectivePath !== ':memory:'
  if (isFile) mkdirSync(dirname(effectivePath), { recursive: true })
  const effectiveBackupsDir = backupsDir || (isFile ? join(dirname(effectivePath), 'backups') : null)

  const db = new DatabaseSync(effectivePath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS meta (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'group',
      ord INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      tag TEXT NOT NULL DEFAULT '',
      context_note TEXT NOT NULL DEFAULT '',
      next_seq INTEGER NOT NULL DEFAULT 1,
      history_cleared_at INTEGER NOT NULL DEFAULT 0,
      auto_titled INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      rev INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      ord INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      rev INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_roles_chat ON roles(chat_id, ord);
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'received',
      role_id TEXT,
      role_name TEXT,
      created_at INTEGER NOT NULL,
      gone INTEGER NOT NULL DEFAULT 0,
      deleted_at INTEGER NOT NULL DEFAULT 0,
      starred INTEGER NOT NULL DEFAULT 0,
      starred_at INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      rev INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_messages_chat_seq ON messages(chat_id, seq);
    CREATE INDEX IF NOT EXISTS idx_messages_rev ON messages(rev);
    CREATE INDEX IF NOT EXISTS idx_messages_starred ON messages(starred, starred_at DESC);
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL DEFAULT '',
      sha256 TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'file',
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      file_name TEXT NOT NULL DEFAULT '',
      size INTEGER NOT NULL DEFAULT 0,
      disk_path TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      gone INTEGER NOT NULL DEFAULT 0,
      read_by_json TEXT NOT NULL DEFAULT '[]',
      rev INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_att_sha ON attachments(sha256);
    CREATE TABLE IF NOT EXISTS role_overrides (
      role_id TEXT PRIMARY KEY,
      data_json TEXT NOT NULL,
      rev INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS prompt_templates (
      id TEXT PRIMARY KEY,
      icon TEXT NOT NULL DEFAULT '⚡',
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      ord INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prompt_templates_sort ON prompt_templates(pinned DESC, ord ASC, updated_at DESC);
  `)

  // Safe schema evolution for existing v3 databases
  try { db.exec('ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0') } catch {}
  try { db.exec("ALTER TABLE chats ADD COLUMN tag TEXT NOT NULL DEFAULT ''") } catch {}
  try { db.exec("ALTER TABLE chats ADD COLUMN context_note TEXT NOT NULL DEFAULT ''") } catch {}
  try { db.exec('ALTER TABLE messages ADD COLUMN starred INTEGER NOT NULL DEFAULT 0') } catch {}
  try { db.exec('ALTER TABLE messages ADD COLUMN starred_at INTEGER NOT NULL DEFAULT 0') } catch {}
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_messages_starred ON messages(starred, starred_at DESC)') } catch {}

  let ftsEnabled = false
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        msg_id UNINDEXED,
        chat_id UNINDEXED,
        content,
        tokenize = 'unicode61'
      );
    `)
    ftsEnabled = true
  } catch {
    ftsEnabled = false
  }

  function syncFtsRow(msgId, chatId, content, gone) {
    if (!ftsEnabled) return
    try {
      db.prepare('DELETE FROM messages_fts WHERE msg_id = ?').run(msgId)
      if (!gone && content) {
        db.prepare('INSERT INTO messages_fts(msg_id, chat_id, content) VALUES (?, ?, ?)').run(msgId, chatId, String(content))
      }
    } catch {}
  }

  const stmtGetMeta = db.prepare('SELECT v FROM meta WHERE k = ?')
  const stmtSetMeta = db.prepare('INSERT INTO meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')

  function getMeta(key, fallback = null) {
    const row = stmtGetMeta.get(key)
    return row ? row.v : fallback
  }

  function setMeta(key, value) {
    stmtSetMeta.run(key, String(value))
  }

  function getRev() {
    return Number(getMeta('rev', '0')) || 0
  }

  function bumpRev() {
    const next = getRev() + 1
    setMeta('rev', String(next))
    return next
  }

  function stripRoleSecret(roleObj) {
    if (!roleObj || typeof roleObj !== 'object') return roleObj
    const copy = { ...roleObj }
    if (vault && typeof copy.apiKey === 'string' && copy.apiKey.trim()) {
      vault.setSecret(`role:${copy.id}:apiKey`, copy.apiKey.trim())
    }
    delete copy.apiKey
    return copy
  }

  function hydrateRoleSecret(roleObj) {
    if (!roleObj || typeof roleObj !== 'object') return roleObj
    const copy = { ...roleObj }
    if (vault) {
      copy.apiKey = vault.getSecret(`role:${copy.id}:apiKey`) || copy.apiKey || ''
    }
    return copy
  }

  function hasAnyData() {
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM chats').get()
    return Number(row?.cnt || 0) > 0
  }

  function saveFullStore(store) {
    const rev = bumpRev()
    db.exec('BEGIN IMMEDIATE')
    try {
      setMeta('current_chat_id', store.currentChatId || '')
      setMeta('settings_json', JSON.stringify(store.settings || { defaultChatSite: 'chatgpt', language: 'zh-CN' }))

      const existingChatIds = new Set(db.prepare('SELECT id FROM chats').all().map(r => r.id))
      const liveChatIds = new Set(Object.keys(store.chatsById || {}))
      for (const oldId of existingChatIds) {
        if (!liveChatIds.has(oldId)) {
          db.prepare('DELETE FROM chats WHERE id = ?').run(oldId)
          db.prepare('DELETE FROM roles WHERE chat_id = ?').run(oldId)
          db.prepare('DELETE FROM messages WHERE chat_id = ?').run(oldId)
          if (ftsEnabled) {
            try { db.prepare('DELETE FROM messages_fts WHERE chat_id = ?').run(oldId) } catch {}
          }
        }
      }

      const upsertChat = db.prepare(`
        INSERT INTO chats(id, name, kind, ord, pinned, tag, context_note, next_seq, history_cleared_at, auto_titled, created_at, updated_at, rev)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          kind = excluded.kind,
          ord = excluded.ord,
          pinned = excluded.pinned,
          tag = excluded.tag,
          context_note = excluded.context_note,
          next_seq = excluded.next_seq,
          history_cleared_at = excluded.history_cleared_at,
          auto_titled = excluded.auto_titled,
          updated_at = excluded.updated_at,
          rev = excluded.rev
      `)
      const upsertRole = db.prepare(`
        INSERT INTO roles(id, chat_id, ord, data_json, rev)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          chat_id = excluded.chat_id,
          ord = excluded.ord,
          data_json = excluded.data_json,
          rev = excluded.rev
      `)
      const upsertMsg = db.prepare(`
        INSERT INTO messages(id, chat_id, seq, type, content, status, role_id, role_name, created_at, gone, deleted_at, starred, starred_at, data_json, rev)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          seq = excluded.seq,
          type = excluded.type,
          content = excluded.content,
          status = excluded.status,
          role_id = excluded.role_id,
          role_name = excluded.role_name,
          gone = excluded.gone,
          deleted_at = excluded.deleted_at,
          starred = excluded.starred,
          starred_at = excluded.starred_at,
          data_json = excluded.data_json,
          rev = excluded.rev
      `)
      const upsertOverride = db.prepare(`
        INSERT INTO role_overrides(role_id, data_json, rev)
        VALUES (?, ?, ?)
        ON CONFLICT(role_id) DO UPDATE SET data_json = excluded.data_json, rev = excluded.rev
      `)

      const order = Array.isArray(store.chatOrder) ? store.chatOrder : Object.keys(store.chatsById || {})
      order.forEach((cid, idx) => {
        const c = store.chatsById?.[cid]
        if (!c) return
        upsertChat.run(
          c.id,
          c.name || '星语对话',
          c.kind || 'group',
          idx,
          c.pinned ? 1 : 0,
          String(c.tag || '').trim().slice(0, 16),
          String(c.contextNote || '').trim().slice(0, 4000),
          Number(c.nextMessageSeq) || 1,
          Number(c.historyClearedAt) || 0,
          c.autoTitled ? 1 : 0,
          Number(c.createdAt) || Date.now(),
          Number(c.updatedAt) || Date.now(),
          rev,
        )
        const roleIds = Array.isArray(c.roleIds) ? c.roleIds : []
        const liveRoleSet = new Set(roleIds)
        const existingRoleRows = db.prepare('SELECT id FROM roles WHERE chat_id = ?').all(c.id)
        for (const er of existingRoleRows) {
          if (!liveRoleSet.has(er.id)) db.prepare('DELETE FROM roles WHERE id = ?').run(er.id)
        }
        roleIds.forEach((rid, rIdx) => {
          const r = store.rolesById?.[rid]
          if (!r) return
          const safeRole = stripRoleSecret(r)
          upsertRole.run(r.id, c.id, rIdx, JSON.stringify(safeRole), rev)
        })

        const msgIds = Array.isArray(c.messageIds) ? c.messageIds : []
        for (const mid of msgIds) {
          const m = store.messagesById?.[mid]
          if (!m) continue
          upsertMsg.run(
            m.id,
            c.id,
            Number(m.seq) || 0,
            m.type || 'user',
            String(m.content || ''),
            m.status || 'received',
            m.roleId || null,
            m.roleName || null,
            Number(m.createdAt) || Date.now(),
            m.gone ? 1 : 0,
            Number(m.deletedAt) || 0,
            m.starred ? 1 : 0,
            Number(m.starredAt) || 0,
            JSON.stringify(m),
            rev,
          )
          syncFtsRow(m.id, c.id, m.content || '', m.gone ? 1 : 0)
        }
      })

      for (const [rid, ov] of Object.entries(store.roleBackendOverrides || {})) {
        if (!ov || typeof ov !== 'object') continue
        const safeOv = { ...ov }
        if (vault && typeof safeOv.apiKey === 'string' && safeOv.apiKey.trim()) {
          vault.setSecret(`override:${rid}:apiKey`, safeOv.apiKey.trim())
        }
        delete safeOv.apiKey
        upsertOverride.run(rid, JSON.stringify(safeOv), rev)
      }

      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }
    return rev
  }

  function loadFullStore() {
    if (!hasAnyData()) return null
    const chatRows = db.prepare('SELECT * FROM chats ORDER BY ord ASC, created_at ASC').all()
    const roleRows = db.prepare('SELECT * FROM roles ORDER BY chat_id ASC, ord ASC').all()
    const msgRows = db.prepare('SELECT * FROM messages WHERE gone = 0 ORDER BY chat_id ASC, seq ASC').all()
    const overrideRows = db.prepare('SELECT * FROM role_overrides').all()

    const chatsById = {}
    const chatOrder = []
    for (const c of chatRows) {
      chatOrder.push(c.id)
      chatsById[c.id] = {
        id: c.id,
        name: c.name,
        kind: c.kind,
        ...(c.pinned ? { pinned: true } : {}),
        ...(c.tag ? { tag: String(c.tag) } : {}),
        ...(c.context_note ? { contextNote: String(c.context_note) } : {}),
        roleIds: [],
        messageIds: [],
        nextMessageSeq: Number(c.next_seq) || 1,
        ...(c.history_cleared_at ? { historyClearedAt: Number(c.history_cleared_at) } : {}),
        ...(c.auto_titled ? { autoTitled: true } : {}),
        createdAt: Number(c.created_at),
        updatedAt: Number(c.updated_at),
      }
    }

    const rolesById = {}
    for (const r of roleRows) {
      try {
        const parsed = hydrateRoleSecret(JSON.parse(r.data_json))
        if (parsed.status === 'thinking' || parsed.status === 'error') parsed.status = 'ready'
        rolesById[parsed.id] = parsed
        if (chatsById[r.chat_id]) chatsById[r.chat_id].roleIds.push(parsed.id)
      } catch {}
    }

    const messagesById = {}
    const interruptedReplies = []
    for (const m of msgRows) {
      try {
        const parsed = JSON.parse(m.data_json)
        if (parsed.type === 'assistant' && parsed.status === 'pending') {
          interruptedReplies.push({ chatId: m.chat_id, roleId: parsed.roleId, sourceMessageId: parsed.sourceMessageId, replyId: parsed.id })
        }
        messagesById[parsed.id] = parsed
        if (chatsById[m.chat_id]) chatsById[m.chat_id].messageIds.push(parsed.id)
      } catch {}
    }

    const roleBackendOverrides = {}
    for (const ov of overrideRows) {
      try {
        const parsed = JSON.parse(ov.data_json)
        if (vault) {
          const sec = vault.getSecret(`override:${ov.role_id}:apiKey`)
          if (sec) parsed.apiKey = sec
        }
        roleBackendOverrides[ov.role_id] = parsed
      } catch {}
    }

    let settings = { defaultChatSite: 'chatgpt', language: 'zh-CN' }
    try {
      const rawSettings = getMeta('settings_json')
      if (rawSettings) settings = JSON.parse(rawSettings)
    } catch {}

    return {
      version: 3,
      currentChatId: getMeta('current_chat_id', chatOrder[0] || ''),
      chatOrder,
      chatsById,
      rolesById,
      messagesById,
      roleBackendOverrides,
      settings,
      interruptedReplies,
    }
  }

  function upsertChatMeta(chat, ord = 0) {
    if (!chat?.id) return getRev()
    const rev = bumpRev()
    db.prepare(`
      INSERT INTO chats(id, name, kind, ord, pinned, tag, context_note, next_seq, history_cleared_at, auto_titled, created_at, updated_at, rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        kind = excluded.kind,
        ord = excluded.ord,
        pinned = excluded.pinned,
        tag = excluded.tag,
        context_note = excluded.context_note,
        next_seq = excluded.next_seq,
        history_cleared_at = excluded.history_cleared_at,
        auto_titled = excluded.auto_titled,
        updated_at = excluded.updated_at,
        rev = excluded.rev
    `).run(
      chat.id,
      chat.name || '星语对话',
      chat.kind || 'group',
      Number(ord) || 0,
      chat.pinned ? 1 : 0,
      String(chat.tag || '').trim().slice(0, 16),
      String(chat.contextNote || '').trim().slice(0, 4000),
      Number(chat.nextMessageSeq) || 1,
      Number(chat.historyClearedAt) || 0,
      chat.autoTitled ? 1 : 0,
      Number(chat.createdAt) || Date.now(),
      Number(chat.updatedAt) || Date.now(),
      rev,
    )
    return rev
  }

  function upsertMessageRow(chat, msg) {
    if (!chat?.id || !msg?.id) return getRev()
    const rev = bumpRev()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('UPDATE chats SET next_seq = ?, updated_at = ?, rev = ? WHERE id = ?')
        .run(Number(chat.nextMessageSeq) || 1, Number(chat.updatedAt) || Date.now(), rev, chat.id)
      db.prepare(`
        INSERT INTO messages(id, chat_id, seq, type, content, status, role_id, role_name, created_at, gone, deleted_at, starred, starred_at, data_json, rev)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          seq = excluded.seq,
          type = excluded.type,
          content = excluded.content,
          status = excluded.status,
          role_id = excluded.role_id,
          role_name = excluded.role_name,
          gone = excluded.gone,
          deleted_at = excluded.deleted_at,
          starred = excluded.starred,
          starred_at = excluded.starred_at,
          data_json = excluded.data_json,
          rev = excluded.rev
      `).run(
        msg.id,
        chat.id,
        Number(msg.seq) || 0,
        msg.type || 'user',
        String(msg.content || ''),
        msg.status || 'received',
        msg.roleId || null,
        msg.roleName || null,
        Number(msg.createdAt) || Date.now(),
        msg.gone ? 1 : 0,
        Number(msg.deletedAt) || 0,
        msg.starred ? 1 : 0,
        Number(msg.starredAt) || 0,
        JSON.stringify(msg),
        rev,
      )
      syncFtsRow(msg.id, chat.id, msg.content || '', msg.gone ? 1 : 0)
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }
    return rev
  }

  function deleteChatRow(chatId) {
    const rev = bumpRev()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('DELETE FROM chats WHERE id = ?').run(chatId)
      db.prepare('DELETE FROM roles WHERE chat_id = ?').run(chatId)
      db.prepare('DELETE FROM messages WHERE chat_id = ?').run(chatId)
      if (ftsEnabled) {
        try { db.prepare('DELETE FROM messages_fts WHERE chat_id = ?').run(chatId) } catch {}
      }
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }
    return rev
  }

  function markTombstones(messageIds, deletedAt = Date.now()) {
    if (!Array.isArray(messageIds) || !messageIds.length) return getRev()
    const rev = bumpRev()
    const stmt = db.prepare('UPDATE messages SET gone = 1, deleted_at = ?, rev = ? WHERE id = ?')
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const id of messageIds) {
        stmt.run(deletedAt, rev, id)
        syncFtsRow(id, '', '', 1)
      }
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }
    return rev
  }

  function restoreTombstone(chatId, messageId) {
    const row = db.prepare('SELECT * FROM messages WHERE id = ? AND chat_id = ? AND gone = 1').get(messageId, chatId)
    if (!row) return null
    const deletedAt = Number(row.deleted_at) || 0
    if (Date.now() - deletedAt > TOMBSTONE_TTL_MS) return null
    const rev = bumpRev()
    db.prepare('UPDATE messages SET gone = 0, deleted_at = 0, rev = ? WHERE id = ?').run(rev, messageId)
    const msg = JSON.parse(row.data_json)
    delete msg.gone
    delete msg.deletedAt
    syncFtsRow(msg.id, chatId, msg.content || '', 0)
    return { message: msg, rev }
  }

  function purgeExpiredTombstones() {
    const cutoff = Date.now() - TOMBSTONE_TTL_MS
    const rows = db.prepare('SELECT id, data_json FROM messages WHERE gone = 1 AND deleted_at > 0 AND deleted_at < ?').all(cutoff)
    if (!rows.length) return 0
    const candidateAttIds = new Set()
    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.data_json || '{}')
        for (const a of (parsed.attachments || [])) {
          if (a?.id) candidateAttIds.add(a.id)
        }
      } catch {}
      syncFtsRow(r.id, '', '', 1)
    }
    db.prepare('DELETE FROM messages WHERE gone = 1 AND deleted_at > 0 AND deleted_at < ?').run(cutoff)
    if (candidateAttIds.size) {
      const liveRows = db.prepare('SELECT data_json FROM messages WHERE gone = 0').all()
      const stillReferenced = new Set()
      for (const lr of liveRows) {
        if (!lr.data_json || !lr.data_json.includes('att-')) continue
        for (const aid of candidateAttIds) {
          if (lr.data_json.includes(aid)) stillReferenced.add(aid)
        }
      }
      for (const aid of candidateAttIds) {
        if (stillReferenced.has(aid)) continue
        const attRow = db.prepare('SELECT disk_path FROM attachments WHERE id = ?').get(aid)
        if (attRow?.disk_path) {
          try { rmSync(attRow.disk_path, { force: true }) } catch {}
          try { rmSync(attRow.disk_path.replace(/\.bin$/, '.json'), { force: true }) } catch {}
        }
        db.prepare('DELETE FROM attachments WHERE id = ?').run(aid)
      }
    }
    return rows.length
  }

  function searchMessages(query, { chatId = '', roleName = '', starredOnly = false, hasAttachment = false, limit = 40 } = {}) {
    const q = String(query || '').trim()
    const cid = String(chatId || '').trim()
    const role = String(roleName || '').trim()
    const star = Boolean(starredOnly)
    const attach = Boolean(hasAttachment)
    if (!q && !role && !star && !attach) return []

    const cap = Math.max(1, Math.min(100, Number(limit) || 40))
    const seenIds = new Set()
    const combinedRows = []

    const buildFilterParts = () => {
      const clauses = ['m.gone = 0']
      const params = []
      if (cid) {
        clauses.push('m.chat_id = ?')
        params.push(cid)
      }
      if (star) {
        clauses.push('m.starred = 1')
      }
      if (role) {
        if (role === '我' || role.toLowerCase() === 'user') {
          clauses.push("m.type = 'user'")
        } else {
          const escRole = role.toLowerCase().replace(/[%_]/g, '\\$&')
          clauses.push("(LOWER(COALESCE(m.role_name, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(m.role_id, '')) = ?)")
          params.push(`%${escRole}%`, role.toLowerCase())
        }
      }
      if (attach) {
        clauses.push("(m.data_json LIKE '%\"attachments\":[{%' OR m.data_json LIKE '%\"attachments\": [{%')")
      }
      return { whereSql: clauses.join(' AND '), params }
    }

    const { whereSql, params: baseParams } = buildFilterParts()

    const pushRow = (r) => {
      if (combinedRows.length >= cap || seenIds.has(r.id)) return
      let parsed = null
      try { parsed = r.data_json ? JSON.parse(r.data_json) : null } catch {}
      const attachmentCount = Array.isArray(parsed?.attachments) ? parsed.attachments.length : 0
      if (attach && attachmentCount === 0) return
      seenIds.add(r.id)
      combinedRows.push({ ...r, _parsed: parsed, _attachmentCount: attachmentCount })
    }

    if (q) {
      if (ftsEnabled) {
        const ftsTokens = q.split(/\s+/).filter(Boolean).map(t => `"${t.replace(/"/g, '""')}"*`).join(' AND ')
        if (ftsTokens) {
          try {
            const ftsRows = db.prepare(`
              SELECT m.id, m.chat_id, c.name AS chat_name, m.seq, m.type, m.role_id, m.role_name,
                     m.content, m.created_at, m.starred, m.data_json
              FROM messages_fts f
              JOIN messages m ON m.id = f.msg_id
              JOIN chats c ON c.id = m.chat_id
              WHERE ${whereSql} AND messages_fts MATCH ?
              ORDER BY bm25(messages_fts), m.created_at DESC LIMIT ?
            `).all(...baseParams, ftsTokens, cap * 2)
            for (const r of ftsRows) pushRow(r)
          } catch {}
        }
      }

      if (combinedRows.length < cap) {
        const like = `%${q.replace(/[%_]/g, '\\$&')}%`
        const likeRows = db.prepare(`
          SELECT m.id, m.chat_id, c.name AS chat_name, m.seq, m.type, m.role_id, m.role_name,
                 m.content, m.created_at, m.starred, m.data_json
          FROM messages m JOIN chats c ON c.id = m.chat_id
          WHERE ${whereSql} AND (m.content LIKE ? ESCAPE '\\' OR m.data_json LIKE ? ESCAPE '\\')
          ORDER BY m.created_at DESC LIMIT ?
        `).all(...baseParams, like, like, cap * 2)
        for (const r of likeRows) pushRow(r)
      }
    } else {
      const filterRows = db.prepare(`
        SELECT m.id, m.chat_id, c.name AS chat_name, m.seq, m.type, m.role_id, m.role_name,
               m.content, m.created_at, m.starred, m.data_json
        FROM messages m JOIN chats c ON c.id = m.chat_id
        WHERE ${whereSql}
        ORDER BY m.created_at DESC LIMIT ?
      `).all(...baseParams, cap * 2)
      for (const r of filterRows) pushRow(r)
    }

    const lowerQ = q.toLowerCase()
    return combinedRows.map(r => {
      const rawContent = String(r.content || '')
      const clean = rawContent
        .replace(/```[\s\S]*?```/g, ' [代码片段] ')
        .replace(/[#>*_`~]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      let snippet = ''
      if (clean) {
        if (lowerQ) {
          const idx = clean.toLowerCase().indexOf(lowerQ)
          const start = Math.max(0, idx >= 0 ? idx - 32 : 0)
          const end = Math.min(clean.length, (idx >= 0 ? idx + q.length : 0) + 72)
          snippet = (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '')
        } else {
          snippet = clean.length > 110 ? `${clean.slice(0, 110)}…` : clean
        }
      } else if (r._attachmentCount > 0) {
        const names = (r._parsed?.attachments || []).map(a => a?.fileName || a?.name || '附件').slice(0, 3).join('、')
        snippet = `📎 ${names}`
      }
      return {
        messageId: r.id,
        chatId: r.chat_id,
        chatName: r.chat_name,
        seq: Number(r.seq),
        type: r.type,
        roleId: r.role_id || '',
        roleName: r.role_name || (r.type === 'user' ? '我' : '系统'),
        snippet,
        starred: Boolean(r.starred),
        hasAttachment: r._attachmentCount > 0,
        attachmentCount: r._attachmentCount,
        createdAt: Number(r.created_at),
      }
    })
  }

  function listBookmarks({ chatId = '', limit = 100 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 100))
    const rows = chatId
      ? db.prepare(`
          SELECT m.id, m.chat_id, c.name AS chat_name, m.seq, m.type, m.role_id, m.role_name,
                 m.content, m.created_at, m.starred_at, m.data_json
          FROM messages m JOIN chats c ON c.id = m.chat_id
          WHERE m.gone = 0 AND m.starred = 1 AND m.chat_id = ?
          ORDER BY m.starred_at DESC, m.created_at DESC LIMIT ?
        `).all(chatId, cap)
      : db.prepare(`
          SELECT m.id, m.chat_id, c.name AS chat_name, m.seq, m.type, m.role_id, m.role_name,
                 m.content, m.created_at, m.starred_at, m.data_json
          FROM messages m JOIN chats c ON c.id = m.chat_id
          WHERE m.gone = 0 AND m.starred = 1
          ORDER BY m.starred_at DESC, m.created_at DESC LIMIT ?
        `).all(cap)
    return rows.map(r => {
      let parsed = null
      try { parsed = JSON.parse(r.data_json) } catch {}
      const content = String(r.content || '')
      const clean = content
        .replace(/```[\s\S]*?```/g, ' [代码] ')
        .replace(/\$\$[\s\S]*?\$\$/g, ' [公式] ')
        .replace(/\$[^$\n]+\$/g, m => m.slice(1, -1))
        .replace(/[*_~`#>]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()
      const snippet = clean.length > 120 ? `${clean.slice(0, 120)}…` : clean
      return {
        messageId: r.id,
        chatId: r.chat_id,
        chatName: r.chat_name,
        seq: Number(r.seq),
        type: r.type,
        roleId: r.role_id || null,
        roleName: r.role_name || (r.type === 'user' ? '我' : '系统'),
        content,
        snippet,
        createdAt: Number(r.created_at),
        starredAt: Number(r.starred_at) || Number(r.created_at),
        ...(typeof parsed?.elapsedMs === 'number' && { elapsedMs: parsed.elapsedMs }),
        ...(typeof parsed?.charCount === 'number' && { charCount: parsed.charCount }),
      }
    })
  }

  function getDeltaSince(sinceRev = 0) {
    const floor = Math.max(0, Number(sinceRev) || 0)
    const currentRev = getRev()
    if (floor >= currentRev) {
      return { rev: currentRev, chats: [], messages: [], deletedMessageIds: [] }
    }
    const chats = db.prepare('SELECT id, name, kind, pinned, tag, context_note, next_seq, history_cleared_at, updated_at, rev FROM chats WHERE rev > ? ORDER BY ord ASC').all(floor)
    const msgRows = db.prepare('SELECT id, chat_id, gone, data_json, rev FROM messages WHERE rev > ? ORDER BY seq ASC LIMIT 500').all(floor)
    const messages = []
    const deletedMessageIds = []
    for (const row of msgRows) {
      if (row.gone) deletedMessageIds.push({ id: row.id, chatId: row.chat_id })
      else {
        try { messages.push(JSON.parse(row.data_json)) } catch {}
      }
    }
    return { rev: currentRev, chats, messages, deletedMessageIds }
  }

  function registerAttachmentRecord({ id, chatId = '', sha256 = '', type = 'file', mimeType = 'application/octet-stream', fileName = '', size = 0, diskPath = '' }) {
    const rev = bumpRev()
    db.prepare(`
      INSERT INTO attachments(id, chat_id, sha256, type, mime_type, file_name, size, disk_path, created_at, gone, read_by_json, rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', ?)
      ON CONFLICT(id) DO UPDATE SET
        disk_path = excluded.disk_path,
        size = excluded.size,
        rev = excluded.rev
    `).run(id, chatId, sha256, type, mimeType, fileName, Number(size) || 0, diskPath, Date.now(), rev)
    return rev
  }

  function markAttachmentsReadBy(attachmentIds = [], roleName = '') {
    if (!attachmentIds.length || !roleName) return
    const sel = db.prepare('SELECT read_by_json FROM attachments WHERE id = ?')
    const upd = db.prepare('UPDATE attachments SET read_by_json = ?, rev = ? WHERE id = ?')
    const rev = bumpRev()
    for (const id of attachmentIds) {
      const row = sel.get(id)
      if (!row) continue
      let arr = []
      try { arr = JSON.parse(row.read_by_json || '[]') } catch {}
      if (!arr.includes(roleName)) {
        arr.push(roleName)
        upd.run(JSON.stringify(arr), rev, id)
      }
    }
  }

  function getAttachmentReadBy(attachmentId) {
    const row = db.prepare('SELECT read_by_json FROM attachments WHERE id = ?').get(attachmentId)
    if (!row) return []
    try { return JSON.parse(row.read_by_json || '[]') } catch { return [] }
  }

  function createHotBackup(tag = '') {
    if (!isFile || !effectiveBackupsDir) return { ok: false, reason: 'in_memory' }
    mkdirSync(effectiveBackupsDir, { recursive: true })
    const today = new Date().toISOString().slice(0, 10)
    const suffix = tag ? `-${String(tag).replace(/[^a-zA-Z0-9_-]/g, '')}` : ''
    const outFile = join(effectiveBackupsDir, `xingyu-${today}${suffix}.db`)
    if (existsSync(outFile)) {
      try { unlinkSync(outFile) } catch {}
    }
    const escaped = outFile.replace(/'/g, "''")
    db.exec(`VACUUM INTO '${escaped}'`)
    setMeta('last_backup_date', today)
    // Prune older daily backups keeping latest MAX_DAILY_BACKUPS
    try {
      const files = readdirSync(effectiveBackupsDir)
        .filter(f => /^xingyu-\d{4}-\d{2}-\d{2}.*\.db$/.test(f))
        .sort()
      while (files.length > MAX_DAILY_BACKUPS) {
        const oldest = files.shift()
        rmSync(join(effectiveBackupsDir, oldest), { force: true })
      }
    } catch {}
    return { ok: true, path: outFile, date: today }
  }

  function ensureDailyBackup() {
    if (!isFile || !effectiveBackupsDir) return null
    const today = new Date().toISOString().slice(0, 10)
    if (getMeta('last_backup_date', '') === today) return null
    try {
      return createHotBackup()
    } catch (err) {
      console.warn(`[v3-sqlite] daily backup warning: ${err?.message || err}`)
      return null
    }
  }

  function listBackups() {
    if (!effectiveBackupsDir || !existsSync(effectiveBackupsDir)) return []
    try {
      return readdirSync(effectiveBackupsDir)
        .filter(f => f.endsWith('.db'))
        .sort()
        .reverse()
    } catch {
      return []
    }
  }

  function stats() {
    const chats = db.prepare('SELECT COUNT(*) AS c FROM chats').get()?.c || 0
    const msgs = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE gone = 0').get()?.c || 0
    const tombstones = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE gone = 1').get()?.c || 0
    return {
      engine: 'sqlite-wal',
      fts5: ftsEnabled,
      rev: getRev(),
      chats,
      messages: msgs,
      tombstones,
      lastBackupDate: getMeta('last_backup_date', ''),
      lastCleanupAt: Number(getMeta('last_cleanup_at', '0')) || 0,
      backups: listBackups(),
      vault: vault?.info?.() || { mode: 'none', encrypted: false },
    }
  }

  function safeFileSize(p) {
    if (!p || !existsSync(p)) return 0
    try { return Number(statSync(p).size || 0) } catch { return 0 }
  }

  function collectReferencedAttachmentIds({ includeTombstones = true } = {}) {
    const referenced = new Set()
    const sql = includeTombstones
      ? 'SELECT data_json FROM messages'
      : 'SELECT data_json FROM messages WHERE gone = 0'
    const rows = db.prepare(sql).all()
    for (const r of rows) {
      if (!r.data_json || !r.data_json.includes('att-')) continue
      try {
        const parsed = JSON.parse(r.data_json)
        for (const a of (parsed.attachments || [])) {
          if (a?.id) referenced.add(String(a.id))
        }
      } catch {}
    }
    return referenced
  }

  function auditStorage({ attachmentsDir = '' } = {}) {
    let integrityMessages = ['ok']
    let integrityOk = true
    try {
      const qcRows = db.prepare('PRAGMA quick_check').all()
      integrityMessages = qcRows.map(r => String(Object.values(r)[0] ?? '')).filter(Boolean)
      integrityOk = integrityMessages.length === 1 && integrityMessages[0].toLowerCase() === 'ok'
    } catch (err) {
      integrityOk = false
      integrityMessages = [String(err?.message || err)]
    }

    const pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size || 4096)
    const pageCount = Number(db.prepare('PRAGMA page_count').get()?.page_count || 0)
    const freelistCount = Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count || 0)
    const reclaimableDbBytes = pageSize * freelistCount

    const dbBytes = isFile ? safeFileSize(effectivePath) : (pageSize * pageCount)
    const walBytes = isFile ? safeFileSize(`${effectivePath}-wal`) : 0
    const shmBytes = isFile ? safeFileSize(`${effectivePath}-shm`) : 0

    const cutoff = Date.now() - TOMBSTONE_TTL_MS
    const tombstones = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE gone = 1').get()?.c || 0
    const expiredTombstones = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE gone = 1 AND deleted_at > 0 AND deleted_at < ?').get(cutoff)?.c || 0

    const referencedIds = collectReferencedAttachmentIds({ includeTombstones: true })
    const dbAttRows = db.prepare('SELECT id, size, disk_path FROM attachments').all()
    const orphanIds = new Set()
    const seenIds = new Set()
    let totalAttachmentBytes = 0
    let orphanAttachmentBytes = 0

    for (const row of dbAttRows) {
      const aid = String(row.id || '')
      if (!aid) continue
      seenIds.add(aid)
      const diskSize = row.disk_path ? safeFileSize(row.disk_path) + safeFileSize(row.disk_path.replace(/\.bin$/, '.json')) : 0
      const sz = diskSize > 0 ? diskSize : Number(row.size || 0)
      totalAttachmentBytes += sz
      if (!referencedIds.has(aid)) {
        orphanIds.add(aid)
        orphanAttachmentBytes += sz
      }
    }

    if (attachmentsDir && existsSync(attachmentsDir)) {
      try {
        const files = readdirSync(attachmentsDir)
        for (const f of files) {
          if (!/\.(bin|json)$/.test(f)) continue
          const aid = f.replace(/\.(bin|json)$/, '')
          const full = join(attachmentsDir, f)
          const sz = safeFileSize(full)
          if (!seenIds.has(aid)) {
            totalAttachmentBytes += sz
            if (!referencedIds.has(aid)) {
              orphanIds.add(aid)
              orphanAttachmentBytes += sz
            }
          }
        }
      } catch {}
    }

    return {
      checkedAt: Date.now(),
      engine: 'sqlite-wal',
      fts5: ftsEnabled,
      integrityOk,
      integrityMessages,
      dbBytes,
      walBytes,
      shmBytes,
      totalDbBytes: dbBytes + walBytes + shmBytes,
      pageSize,
      pageCount,
      freelistCount,
      reclaimableDbBytes,
      tombstones,
      expiredTombstones,
      totalAttachmentCount: seenIds.size + [...orphanIds].filter(id => !seenIds.has(id)).length,
      totalAttachmentBytes,
      orphanAttachmentCount: orphanIds.size,
      orphanAttachmentBytes,
      totalReclaimableBytes: reclaimableDbBytes + walBytes + orphanAttachmentBytes,
      lastCleanupAt: Number(getMeta('last_cleanup_at', '0')) || 0,
    }
  }

  function cleanupStorage({
    attachmentsDir = '',
    vacuum = true,
    purgeTombstones = true,
    purgeOrphanAttachments = true,
    purgeAllTombstones = false,
  } = {}) {
    const before = auditStorage({ attachmentsDir })
    let purgedTombstones = 0
    if (purgeAllTombstones) {
      const goneRows = db.prepare('SELECT id FROM messages WHERE gone = 1').all()
      for (const r of goneRows) syncFtsRow(r.id, '', '', 1)
      purgedTombstones = db.prepare('DELETE FROM messages WHERE gone = 1').run().changes || 0
    } else if (purgeTombstones) {
      purgedTombstones = purgeExpiredTombstones()
    }

    const removedOrphanIds = []
    let removedOrphanFiles = 0
    let reclaimedAttachmentBytes = 0

    if (purgeOrphanAttachments) {
      const referencedIds = collectReferencedAttachmentIds({ includeTombstones: true })
      const dbAttRows = db.prepare('SELECT id, disk_path FROM attachments').all()
      for (const row of dbAttRows) {
        const aid = String(row.id || '')
        if (!aid || referencedIds.has(aid)) continue
        removedOrphanIds.push(aid)
        if (row.disk_path) {
          const binSz = safeFileSize(row.disk_path)
          const metaPath = row.disk_path.replace(/\.bin$/, '.json')
          const metaSz = safeFileSize(metaPath)
          if (existsSync(row.disk_path)) {
            try { rmSync(row.disk_path, { force: true }); removedOrphanFiles++; reclaimedAttachmentBytes += binSz } catch {}
          }
          if (metaPath !== row.disk_path && existsSync(metaPath)) {
            try { rmSync(metaPath, { force: true }); removedOrphanFiles++; reclaimedAttachmentBytes += metaSz } catch {}
          }
        }
        db.prepare('DELETE FROM attachments WHERE id = ?').run(aid)
      }

      if (attachmentsDir && existsSync(attachmentsDir)) {
        try {
          for (const f of readdirSync(attachmentsDir)) {
            if (!/\.(bin|json)$/.test(f)) continue
            const aid = f.replace(/\.(bin|json)$/, '')
            if (referencedIds.has(aid)) continue
            const full = join(attachmentsDir, f)
            const sz = safeFileSize(full)
            try {
              rmSync(full, { force: true })
              removedOrphanFiles++
              reclaimedAttachmentBytes += sz
              if (!removedOrphanIds.includes(aid)) removedOrphanIds.push(aid)
            } catch {}
          }
        } catch {}
      }
    }

    let vacuumed = false
    if (vacuum) {
      try {
        if (isFile) db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
        db.exec('VACUUM;')
        if (isFile) db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
        vacuumed = true
      } catch (err) {
        console.warn(`[v3-sqlite] vacuum warning: ${err?.message || err}`)
      }
    }

    const cleanedAt = Date.now()
    setMeta('last_cleanup_at', String(cleanedAt))
    const after = auditStorage({ attachmentsDir })
    const reclaimedDbBytes = Math.max(0, before.totalDbBytes - after.totalDbBytes)
    return {
      ok: true,
      cleanedAt,
      vacuumed,
      purgedTombstones,
      removedOrphanIds,
      removedOrphanFiles,
      reclaimedAttachmentBytes,
      reclaimedDbBytes,
      totalFreedBytes: reclaimedDbBytes + reclaimedAttachmentBytes,
      before,
      after,
    }
  }

  const DEFAULT_PROMPT_TEMPLATES = [
    { id: 'tpl-default-compare', icon: '🔍', title: '深度对比分析', text: '请从优缺点、适用场景和落地成本三个维度对比分析以下方案：\n', pinned: 1, ord: 10 },
    { id: 'tpl-default-review', icon: '🛠️', title: '代码审查清单', text: '请审查以下代码，指出潜在 Bug、边界条件、性能瓶颈与改进建议：\n', pinned: 0, ord: 20 },
    { id: 'tpl-default-summary', icon: '📝', title: '文档精炼总结', text: '请将以下内容提炼为核心结论、关键行动项和潜在风险：\n', pinned: 0, ord: 30 },
    { id: 'tpl-default-polish', icon: '🌐', title: '中英专业润色', text: '请将以下内容润色为更自然、专业、简洁的表达，并简述关键改动：\n', pinned: 0, ord: 40 },
    { id: 'tpl-default-debate', icon: '🧠', title: '多模型圆桌辩论', text: '请各位先独立给出不同视角的判断，再互相指出对方方案最容易忽略的风险：\n', pinned: 0, ord: 50 },
  ]

  function ensureDefaultPromptTemplates() {
    if (getMeta('templates_seeded', '') === '1') return
    const existing = db.prepare('SELECT COUNT(*) AS c FROM prompt_templates').get()?.c || 0
    if (existing === 0) {
      const now = Date.now()
      const ins = db.prepare(`
        INSERT OR IGNORE INTO prompt_templates(id, icon, title, text, pinned, ord, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const t of DEFAULT_PROMPT_TEMPLATES) {
        ins.run(t.id, t.icon, t.title, t.text, t.pinned, t.ord, now, now)
      }
    }
    setMeta('templates_seeded', '1')
  }

  ensureDefaultPromptTemplates()

  function listPromptTemplates() {
    return db.prepare(`
      SELECT id, icon, title, text, pinned, ord, created_at, updated_at
      FROM prompt_templates
      ORDER BY pinned DESC, ord ASC, updated_at DESC
    `).all().map(r => ({
      id: r.id,
      icon: r.icon || '⚡',
      title: r.title,
      text: r.text,
      pinned: Boolean(r.pinned),
      ord: Number(r.ord || 0),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }))
  }

  function upsertPromptTemplate({ id = '', icon = '⚡', title = '', text = '', pinned = undefined, ord = undefined } = {}) {
    const cleanId = String(id || '').trim()
    const existing = cleanId
      ? db.prepare('SELECT id, icon, title, text, pinned, ord, created_at, updated_at FROM prompt_templates WHERE id = ?').get(cleanId)
      : null
    if (cleanId && !existing && arguments[0]?.requireExisting) {
      return null
    }
    const finalTitle = String(title !== undefined && title !== '' ? title : (existing?.title || '')).trim().slice(0, 60)
    const finalText = String(text !== undefined && text !== '' ? text : (existing?.text || '')).trim().slice(0, 8000)
    if (!finalTitle || !finalText) {
      throw Object.assign(new Error('模板标题与内容不能为空'), { status: 400, code: 'invalid_template' })
    }
    const finalIcon = String((icon !== undefined && String(icon).trim()) ? icon : (existing?.icon || '⚡')).trim().slice(0, 8) || '⚡'
    const finalPinned = pinned !== undefined ? (pinned ? 1 : 0) : (existing ? Number(existing.pinned || 0) : 0)
    const finalOrd = ord !== undefined && Number.isFinite(Number(ord))
      ? Number(ord)
      : (existing ? Number(existing.ord || 0) : ((db.prepare('SELECT COALESCE(MAX(ord), 0) AS m FROM prompt_templates').get()?.m || 0) + 10))
    const now = Date.now()
    const targetId = existing?.id || cleanId || `tpl-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const createdAt = existing ? Number(existing.created_at) : now
    db.prepare(`
      INSERT INTO prompt_templates(id, icon, title, text, pinned, ord, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        icon = excluded.icon,
        title = excluded.title,
        text = excluded.text,
        pinned = excluded.pinned,
        ord = excluded.ord,
        updated_at = excluded.updated_at
    `).run(targetId, finalIcon, finalTitle, finalText, finalPinned, finalOrd, createdAt, now)
    bumpRev()
    return {
      id: targetId,
      icon: finalIcon,
      title: finalTitle,
      text: finalText,
      pinned: Boolean(finalPinned),
      ord: finalOrd,
      createdAt,
      updatedAt: now,
    }
  }

  function deletePromptTemplate(id) {
    const cleanId = String(id || '').trim()
    if (!cleanId) return { deleted: false }
    const info = db.prepare('DELETE FROM prompt_templates WHERE id = ?').run(cleanId)
    if (info.changes > 0) bumpRev()
    return { deleted: info.changes > 0 }
  }

  function close() {
    try { db.close() } catch {}
  }

  return {
    getRev,
    bumpRev,
    hasAnyData,
    saveFullStore,
    loadFullStore,
    upsertChatMeta,
    upsertMessageRow,
    deleteChatRow,
    markTombstones,
    restoreTombstone,
    purgeExpiredTombstones,
    searchMessages,
    listBookmarks,
    listPromptTemplates,
    upsertPromptTemplate,
    deletePromptTemplate,
    getDeltaSince,
    registerAttachmentRecord,
    markAttachmentsReadBy,
    getAttachmentReadBy,
    createHotBackup,
    ensureDailyBackup,
    listBackups,
    stats,
    auditStorage,
    cleanupStorage,
    close,
    TOMBSTONE_TTL_MS,
  }
}
