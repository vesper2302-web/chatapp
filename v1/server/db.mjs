import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_BOTS } from './bots/prompts.mjs';
import { generateShortCode, hashToken } from './auth.mjs';

export function createDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      avatar_color TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS device_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      device_name TEXT NOT NULL,
      device_type TEXT NOT NULL DEFAULT 'web',
      user_agent TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'group', -- 'group' | 'dm-bot'
      dm_bot_id TEXT,
      invite_code TEXT NOT NULL UNIQUE,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_members (
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      joined_at TEXT NOT NULL,
      PRIMARY KEY (room_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      sender_type TEXT NOT NULL, -- 'user' | 'bot' | 'system'
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      sender_avatar TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      reply_to_id TEXT,
      status TEXT NOT NULL DEFAULT 'done', -- 'streaming' | 'done' | 'error' | 'cancelled'
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_room_created
      ON messages(room_id, created_at);

    CREATE TABLE IF NOT EXISTS bot_configs (
      bot_id TEXT PRIMARY KEY, -- 'gemini' | 'chatgpt'
      display_name TEXT NOT NULL,
      handle TEXT NOT NULL UNIQUE,
      accent_color TEXT NOT NULL,
      tagline TEXT NOT NULL,
      system_prompt TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      preferred_mode TEXT NOT NULL DEFAULT 'auto', -- 'auto' | 'bridge' | 'local-cli' | 'api'
      api_key TEXT NOT NULL DEFAULT '',
      api_base_url TEXT NOT NULL DEFAULT '',
      api_model TEXT NOT NULL DEFAULT '',
      cli_command TEXT NOT NULL DEFAULT '',
      cli_model TEXT NOT NULL DEFAULT '',
      cli_sandbox_mode TEXT NOT NULL DEFAULT 'safe-chat', -- 'safe-chat' | 'read-only'
      temperature REAL NOT NULL DEFAULT 0.7,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS worker_nodes (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      platform TEXT NOT NULL DEFAULT '',
      hostname TEXT NOT NULL DEFAULT '',
      cli_capabilities_json TEXT NOT NULL DEFAULT '{}',
      access_policy TEXT NOT NULL DEFAULT 'room-members', -- 'only-me' | 'room-members' | 'specific-users'
      allowed_users_json TEXT NOT NULL DEFAULT '[]',
      max_concurrent INTEGER NOT NULL DEFAULT 1,
      paused INTEGER NOT NULL DEFAULT 0,
      tasks_completed INTEGER NOT NULL DEFAULT 0,
      last_seen_at TEXT,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS pairing_codes (
      code TEXT PRIMARY KEY,
      kind TEXT NOT NULL, -- 'device-login' | 'node-pair'
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payload_json TEXT NOT NULL DEFAULT '{}',
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_type TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      detail_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);

  const now = () => new Date().toISOString();

  // Seed default Gemini & ChatGPT bots
  const insertBot = db.prepare(`
    INSERT OR IGNORE INTO bot_configs (
      bot_id, display_name, handle, accent_color, tagline, system_prompt,
      enabled, preferred_mode, api_key, api_base_url, api_model,
      cli_command, cli_model, cli_sandbox_mode, temperature, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 'safe-chat', 0.7, ?)
  `);

  for (const bot of Object.values(DEFAULT_BOTS)) {
    // Only honor explicit Xingyu-scoped env vars; never auto-hijack ambient OPENAI_API_KEY (e.g. DeepSeek/proxy keys)
    const envApiKey = bot.botId === 'gemini'
      ? (process.env.XINGYU_GEMINI_API_KEY || '')
      : (process.env.XINGYU_OPENAI_API_KEY || '');
    const envBaseUrl = bot.botId === 'gemini'
      ? (process.env.XINGYU_GEMINI_API_BASE_URL || bot.apiBaseUrl)
      : (process.env.XINGYU_OPENAI_API_BASE_URL || bot.apiBaseUrl);
    const envModel = bot.botId === 'gemini'
      ? (process.env.XINGYU_GEMINI_MODEL || bot.apiModel)
      : (process.env.XINGYU_OPENAI_MODEL || bot.apiModel);

    insertBot.run(
      bot.botId,
      bot.displayName,
      bot.handle,
      bot.accentColor,
      bot.tagline,
      bot.systemPrompt,
      'auto',
      envApiKey,
      envBaseUrl,
      envModel,
      bot.cliCommand,
      bot.cliModel || '',
      now()
    );

    // Upgrade untouched legacy default system prompts to the more natural conversational prompt
    const existingBot = db.prepare('SELECT system_prompt FROM bot_configs WHERE bot_id = ?').get(bot.botId);
    if (existingBot?.system_prompt && String(existingBot.system_prompt).startsWith('你是星语聊（XingyuChat）群聊中的 AI 角色')) {
      db.prepare('UPDATE bot_configs SET system_prompt = ?, updated_at = ? WHERE bot_id = ?').run(
        bot.systemPrompt,
        now(),
        bot.botId
      );
    }
  }

  // Seed default rooms
  const insertRoom = db.prepare(`
    INSERT OR IGNORE INTO rooms (id, slug, name, description, type, dm_bot_id, invite_code, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `);
  insertRoom.run(
    'room-lobby',
    'lobby',
    '星语大厅 · Gemini & ChatGPT',
    '跨设备多人实时聊天室。输入 @gemini、@chatgpt 或 @both 同时召唤两位 AI，或试试 /debate <话题> 让它们辩论！',
    'group',
    null,
    'XINGYU',
    now()
  );
  insertRoom.run(
    'room-dm-gemini',
    'dm-gemini',
    'Gemini 私聊',
    '与 Gemini 一对一对话，无需 @ 提及，所有消息自动直达 Gemini。',
    'dm-bot',
    'gemini',
    'GEMINI',
    now()
  );
  insertRoom.run(
    'room-dm-chatgpt',
    'dm-chatgpt',
    'ChatGPT 私聊',
    '与 ChatGPT 一对一对话，无需 @ 提及，所有消息自动直达 ChatGPT。',
    'dm-bot',
    'chatgpt',
    'CHATGPT',
    now()
  );

  function addAudit(actorType, actorId, action, detail = {}) {
    db.prepare(
      'INSERT INTO audit_logs (id, actor_type, actor_id, action, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(crypto.randomUUID(), actorType, actorId, action, JSON.stringify(detail), now());
  }

  function ensureUserDefaultRooms(userId) {
    const stmt = db.prepare(
      'INSERT OR IGNORE INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
    );
    const ts = now();
    for (const rid of ['room-lobby', 'room-dm-gemini', 'room-dm-chatgpt']) {
      stmt.run(rid, userId, 'member', ts);
    }
  }

  function createUser({ username, displayName, passwordHash, avatarColor, role }) {
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
    const resolvedRole = role || (countRow.cnt === 0 ? 'admin' : 'member');
    const id = crypto.randomUUID();
    const ts = now();
    db.prepare(`
      INSERT INTO users (id, username, display_name, password_hash, avatar_color, role, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, username, displayName, passwordHash, avatarColor, resolvedRole, ts);
    ensureUserDefaultRooms(id);
    addAudit('user', id, 'user.register', { username, role: resolvedRole });
    return getUserById(id);
  }

  function getUserByUsername(username) {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(username) || null;
  }

  function getUserById(id) {
    return db.prepare(
      'SELECT id, username, display_name, avatar_color, role, created_at FROM users WHERE id = ?'
    ).get(id) || null;
  }

  function listUsers() {
    return db.prepare(
      'SELECT id, username, display_name, avatar_color, role, created_at FROM users ORDER BY created_at ASC'
    ).all();
  }

  function createDeviceSession({ userId, rawToken, deviceName, deviceType, userAgent, ipAddress }) {
    const id = crypto.randomUUID();
    const ts = now();
    db.prepare(`
      INSERT INTO device_sessions (id, user_id, token_hash, device_name, device_type, user_agent, ip_address, created_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, hashToken(rawToken), deviceName, deviceType || 'web', userAgent || '', ipAddress || '', ts, ts);
    return db.prepare(
      'SELECT id, user_id, device_name, device_type, user_agent, ip_address, created_at, last_seen_at FROM device_sessions WHERE id = ?'
    ).get(id);
  }

  function getSessionByToken(rawToken) {
    if (!rawToken) return null;
    const row = db.prepare(`
      SELECT s.id AS session_id, s.user_id, s.device_name, s.device_type, s.last_seen_at,
             u.username, u.display_name, u.avatar_color, u.role
      FROM device_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.revoked_at IS NULL
    `).get(hashToken(rawToken));
    if (row) {
      db.prepare('UPDATE device_sessions SET last_seen_at = ? WHERE id = ?').run(now(), row.session_id);
    }
    return row || null;
  }

  function listUserDevices(userId) {
    return db.prepare(`
      SELECT id, device_name, device_type, user_agent, ip_address, created_at, last_seen_at
      FROM device_sessions
      WHERE user_id = ? AND revoked_at IS NULL
      ORDER BY last_seen_at DESC
    `).all(userId);
  }

  function revokeDeviceSession(sessionId, userId) {
    const res = db.prepare(
      'UPDATE device_sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL'
    ).run(now(), sessionId, userId);
    return res.changes > 0;
  }

  function listRoomsForUser(userId) {
    ensureUserDefaultRooms(userId);
    return db.prepare(`
      SELECT r.*,
        (SELECT COUNT(*) FROM room_members rm2 WHERE rm2.room_id = r.id) AS member_count,
        (SELECT m.content FROM messages m WHERE m.room_id = r.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
        (SELECT m.created_at FROM messages m WHERE m.room_id = r.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_at
      FROM rooms r
      JOIN room_members rm ON rm.room_id = r.id
      WHERE rm.user_id = ?
      ORDER BY CASE WHEN r.slug = 'lobby' THEN 0 WHEN r.type = 'dm-bot' THEN 1 ELSE 2 END,
               COALESCE(last_message_at, r.created_at) DESC
    `).all(userId);
  }

  function getRoomById(roomId) {
    return db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId) || null;
  }

  function isRoomMember(roomId, userId) {
    const row = db.prepare('SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?').get(roomId, userId);
    return Boolean(row);
  }

  function getRoomMembers(roomId) {
    return db.prepare(`
      SELECT u.id, u.username, u.display_name, u.avatar_color, rm.role, rm.joined_at
      FROM room_members rm
      JOIN users u ON u.id = rm.user_id
      WHERE rm.room_id = ?
      ORDER BY rm.joined_at ASC
    `).all(roomId);
  }

  function createRoom({ name, description, createdBy }) {
    const id = `room-${crypto.randomUUID().slice(0, 8)}`;
    const inviteCode = generateShortCode(6);
    const ts = now();
    db.prepare(`
      INSERT INTO rooms (id, slug, name, description, type, dm_bot_id, invite_code, created_by, created_at)
      VALUES (?, NULL, ?, ?, 'group', NULL, ?, ?, ?)
    `).run(id, name.trim(), (description || '').trim(), inviteCode, createdBy, ts);
    db.prepare(
      'INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
    ).run(id, createdBy, 'owner', ts);
    addAudit('user', createdBy, 'room.create', { roomId: id, name });
    return getRoomById(id);
  }

  function joinRoomByCode(inviteCode, userId) {
    const room = db.prepare('SELECT * FROM rooms WHERE UPPER(invite_code) = UPPER(?)').get(inviteCode.trim());
    if (!room) return null;
    db.prepare(
      'INSERT OR IGNORE INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
    ).run(room.id, userId, 'member', now());
    return room;
  }

  function createMessage({
    id = crypto.randomUUID(),
    roomId,
    senderType,
    senderId,
    senderName,
    senderAvatar = '',
    content,
    replyToId = null,
    status = 'done',
    metadata = {},
  }) {
    const ts = now();
    db.prepare(`
      INSERT INTO messages (id, room_id, sender_type, sender_id, sender_name, sender_avatar, content, reply_to_id, status, metadata_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      roomId,
      senderType,
      senderId,
      senderName,
      senderAvatar,
      content,
      replyToId,
      status,
      JSON.stringify(metadata),
      ts,
      ts
    );
    return getMessageById(id);
  }

  function updateMessage(id, { content, status, metadata }) {
    const existing = getMessageById(id);
    if (!existing) return null;
    const nextContent = content !== undefined ? content : existing.content;
    const nextStatus = status !== undefined ? status : existing.status;
    const nextMeta = metadata !== undefined ? { ...existing.metadata, ...metadata } : existing.metadata;
    db.prepare(`
      UPDATE messages SET content = ?, status = ?, metadata_json = ?, updated_at = ?
      WHERE id = ?
    `).run(nextContent, nextStatus, JSON.stringify(nextMeta), now(), id);
    return getMessageById(id);
  }

  function parseMessageRow(row) {
    if (!row) return null;
    let metadata = {};
    try {
      metadata = JSON.parse(row.metadata_json || '{}');
    } catch {
      metadata = {};
    }
    return {
      id: row.id,
      roomId: row.room_id,
      senderType: row.sender_type,
      senderId: row.sender_id,
      senderName: row.sender_name,
      senderAvatar: row.sender_avatar,
      content: row.content,
      replyToId: row.reply_to_id,
      status: row.status,
      metadata,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function getMessageById(id) {
    return parseMessageRow(db.prepare('SELECT * FROM messages WHERE id = ?').get(id));
  }

  function listMessages(roomId, { limit = 80, before = null, search = '' } = {}) {
    const capped = Math.min(Math.max(Number(limit) || 80, 1), 200);
    let rows;
    if (search && search.trim()) {
      rows = db.prepare(`
        SELECT * FROM messages
        WHERE room_id = ? AND content LIKE ?
        ORDER BY created_at DESC
        LIMIT ?
      `).all(roomId, `%${search.trim()}%`, capped);
    } else if (before) {
      rows = db.prepare(`
        SELECT * FROM messages
        WHERE room_id = ? AND created_at < ?
        ORDER BY created_at DESC
        LIMIT ?
      `).all(roomId, before, capped);
    } else {
      rows = db.prepare(`
        SELECT * FROM messages
        WHERE room_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `).all(roomId, capped);
    }
    return rows.reverse().map(parseMessageRow);
  }

  function clearRoomMessages(roomId) {
    db.prepare('DELETE FROM messages WHERE room_id = ?').run(roomId);
  }

  function listBotConfigs() {
    return db.prepare('SELECT * FROM bot_configs ORDER BY bot_id ASC').all();
  }

  function getBotConfig(botId) {
    return db.prepare('SELECT * FROM bot_configs WHERE bot_id = ?').get(botId) || null;
  }

  function updateBotConfig(botId, patch) {
    const current = getBotConfig(botId);
    if (!current) return null;
    const fields = {
      display_name: patch.displayName ?? current.display_name,
      tagline: patch.tagline ?? current.tagline,
      system_prompt: patch.systemPrompt ?? current.system_prompt,
      enabled: patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : current.enabled,
      preferred_mode: patch.preferredMode ?? current.preferred_mode,
      api_key: patch.apiKey !== undefined ? patch.apiKey : current.api_key,
      api_base_url: patch.apiBaseUrl ?? current.api_base_url,
      api_model: patch.apiModel ?? current.api_model,
      cli_command: patch.cliCommand ?? current.cli_command,
      cli_model: patch.cliModel ?? current.cli_model,
      cli_sandbox_mode: patch.cliSandboxMode ?? current.cli_sandbox_mode,
      temperature: patch.temperature !== undefined ? Number(patch.temperature) : current.temperature,
      updated_at: now(),
    };
    db.prepare(`
      UPDATE bot_configs
      SET display_name = ?, tagline = ?, system_prompt = ?, enabled = ?,
          preferred_mode = ?, api_key = ?, api_base_url = ?, api_model = ?,
          cli_command = ?, cli_model = ?, cli_sandbox_mode = ?, temperature = ?, updated_at = ?
      WHERE bot_id = ?
    `).run(
      fields.display_name,
      fields.tagline,
      fields.system_prompt,
      fields.enabled,
      fields.preferred_mode,
      fields.api_key,
      fields.api_base_url,
      fields.api_model,
      fields.cli_command,
      fields.cli_model,
      fields.cli_sandbox_mode,
      fields.temperature,
      fields.updated_at,
      botId
    );
    return getBotConfig(botId);
  }

  function createPairingCode({ kind, userId, payload = {}, ttlMinutes = 10 }) {
    const code = generateShortCode(6);
    const ts = now();
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000).toISOString();
    db.prepare(`
      INSERT INTO pairing_codes (code, kind, user_id, payload_json, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(code, kind, userId, JSON.stringify(payload), expiresAt, ts);
    return { code, kind, expiresAt };
  }

  function consumePairingCode(code, expectedKind) {
    const row = db.prepare(
      'SELECT * FROM pairing_codes WHERE UPPER(code) = UPPER(?) AND kind = ? AND used_at IS NULL'
    ).get(String(code || '').trim(), expectedKind);
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) return null;
    db.prepare('UPDATE pairing_codes SET used_at = ? WHERE code = ?').run(now(), row.code);
    let payload = {};
    try {
      payload = JSON.parse(row.payload_json || '{}');
    } catch {
      payload = {};
    }
    return { ...row, payload };
  }

  function createWorkerNode({ ownerUserId, name, rawToken, platform = '', hostname = '', accessPolicy = 'room-members', maxConcurrent = 1 }) {
    const id = `node-${crypto.randomUUID().slice(0, 8)}`;
    const ts = now();
    db.prepare(`
      INSERT INTO worker_nodes (id, owner_user_id, name, token_hash, platform, hostname, access_policy, max_concurrent, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, ownerUserId, name, hashToken(rawToken), platform, hostname, accessPolicy, maxConcurrent, ts);
    addAudit('user', ownerUserId, 'node.create', { nodeId: id, name });
    return getWorkerNodeById(id);
  }

  function parseWorkerRow(row) {
    if (!row) return null;
    let capabilities = {};
    let allowedUsers = [];
    try {
      capabilities = JSON.parse(row.cli_capabilities_json || '{}');
    } catch {
      capabilities = {};
    }
    try {
      allowedUsers = JSON.parse(row.allowed_users_json || '[]');
    } catch {
      allowedUsers = [];
    }
    return {
      id: row.id,
      ownerUserId: row.owner_user_id,
      ownerName: row.owner_name || '',
      name: row.name,
      platform: row.platform,
      hostname: row.hostname,
      capabilities,
      accessPolicy: row.access_policy,
      allowedUsers,
      maxConcurrent: row.max_concurrent,
      paused: Boolean(row.paused),
      tasksCompleted: row.tasks_completed,
      lastSeenAt: row.last_seen_at,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
    };
  }

  function getWorkerNodeById(id) {
    const row = db.prepare(`
      SELECT w.*, u.display_name AS owner_name
      FROM worker_nodes w
      LEFT JOIN users u ON u.id = w.owner_user_id
      WHERE w.id = ?
    `).get(id);
    return parseWorkerRow(row);
  }

  function getWorkerNodeByToken(rawToken) {
    if (!rawToken) return null;
    const row = db.prepare(`
      SELECT w.*, u.display_name AS owner_name
      FROM worker_nodes w
      LEFT JOIN users u ON u.id = w.owner_user_id
      WHERE w.token_hash = ? AND w.revoked_at IS NULL
    `).get(hashToken(rawToken));
    return parseWorkerRow(row);
  }

  function listWorkerNodes() {
    const rows = db.prepare(`
      SELECT w.*, u.display_name AS owner_name
      FROM worker_nodes w
      LEFT JOIN users u ON u.id = w.owner_user_id
      WHERE w.revoked_at IS NULL
      ORDER BY w.created_at DESC
    `).all();
    return rows.map(parseWorkerRow);
  }

  function updateWorkerNode(id, patch) {
    const cur = getWorkerNodeById(id);
    if (!cur) return null;
    db.prepare(`
      UPDATE worker_nodes
      SET name = ?, platform = ?, hostname = ?, cli_capabilities_json = ?,
          access_policy = ?, allowed_users_json = ?, max_concurrent = ?,
          paused = ?, last_seen_at = ?
      WHERE id = ?
    `).run(
      patch.name ?? cur.name,
      patch.platform ?? cur.platform,
      patch.hostname ?? cur.hostname,
      JSON.stringify(patch.capabilities ?? cur.capabilities),
      patch.accessPolicy ?? cur.accessPolicy,
      JSON.stringify(patch.allowedUsers ?? cur.allowedUsers),
      patch.maxConcurrent ?? cur.maxConcurrent,
      patch.paused !== undefined ? (patch.paused ? 1 : 0) : (cur.paused ? 1 : 0),
      patch.lastSeenAt ?? cur.lastSeenAt,
      id
    );
    return getWorkerNodeById(id);
  }

  function incrementWorkerTasks(id) {
    db.prepare('UPDATE worker_nodes SET tasks_completed = tasks_completed + 1, last_seen_at = ? WHERE id = ?')
      .run(now(), id);
  }

  function revokeWorkerNode(id) {
    const res = db.prepare('UPDATE worker_nodes SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), id);
    return res.changes > 0;
  }

  function listAuditLogs(limit = 50) {
    return db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?').all(limit);
  }

  return {
    raw: db,
    close: () => db.close(),
    addAudit,
    createUser,
    getUserByUsername,
    getUserById,
    listUsers,
    createDeviceSession,
    getSessionByToken,
    listUserDevices,
    revokeDeviceSession,
    listRoomsForUser,
    getRoomById,
    isRoomMember,
    getRoomMembers,
    createRoom,
    joinRoomByCode,
    createMessage,
    updateMessage,
    getMessageById,
    listMessages,
    clearRoomMessages,
    listBotConfigs,
    getBotConfig,
    updateBotConfig,
    createPairingCode,
    consumePairingCode,
    createWorkerNode,
    getWorkerNodeById,
    getWorkerNodeByToken,
    listWorkerNodes,
    updateWorkerNode,
    incrementWorkerTasks,
    revokeWorkerNode,
    listAuditLogs,
  };
}
