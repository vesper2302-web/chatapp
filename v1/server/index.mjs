import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.mjs';
import { createDatabase } from './db.mjs';
import { WebSocketHub } from './ws.mjs';
import {
  generateToken,
  hashPassword,
  maskSecret,
  parseBearerToken,
  verifyPassword,
} from './auth.mjs';
import { BridgeRouter } from './bots/bridge-router.mjs';
import { BotOrchestrator } from './bots/orchestrator.mjs';
import { detectLocalClis } from './bots/cli-runner.mjs';
import { getConnectionUrls } from './utils/network.mjs';
import { generateQrSvg } from './utils/qr.mjs';

const AVATAR_COLORS = [
  '#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b',
  '#10b981', '#06b6d4', '#ef4444', '#6366f1',
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || '';
}

function getRequestOrigin(req, defaultProtocol = 'http') {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (!host) return '';
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = fwdProto === 'https' || fwdProto === 'http' ? fwdProto : defaultProtocol;
  return `${proto}://${host}`;
}

function guessDeviceName(ua = '') {
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android 设备';
  if (/Windows/i.test(ua)) return 'Windows PC';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Linux/i.test(ua)) return 'Linux 桌面';
  return 'Web 浏览器';
}

function guessDeviceType(ua = '') {
  if (/iPhone/i.test(ua)) return 'iphone';
  if (/iPad/i.test(ua)) return 'ipad';
  if (/Android.*Mobile/i.test(ua)) return 'android';
  if (/Tablet|Android(?!.*Mobile)/i.test(ua)) return 'tablet';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  if (/Windows/i.test(ua)) return 'windows';
  return 'desktop';
}

function openInBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/d', '/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // ignore browser launch errors in headless environments
  }
}

export function createXingyuServer(overrides = {}) {
  const config = loadConfig(overrides);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.runsDir, { recursive: true });

  const db = createDatabase(config.dbPath);
  const wsHub = new WebSocketHub({ maxPayloadBytes: config.maxWsPayloadBytes });

  function getHubHostInfo() {
    const osLabel =
      process.platform === 'win32'
        ? 'Windows'
        : process.platform === 'darwin'
          ? 'Mac'
          : 'Linux';
    return {
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      osLabel,
      label: `${osLabel} 主机`,
    };
  }

  let orchestrator;
  const broadcastSystemState = () => {
    if (!orchestrator) return;
    wsHub.broadcastAll({
      type: 'state:update',
      hubHost: getHubHostInfo(),
      bots: formatBotsForClient(),
      nodes: bridgeRouter.getNodesWithLiveStatus(),
      presence: wsHub.getOnlinePresence(),
    });
  };

  const bridgeRouter = new BridgeRouter({
    db,
    wsHub,
    onNodeStateChange: broadcastSystemState,
  });

  orchestrator = new BotOrchestrator({
    db,
    wsHub,
    bridgeRouter,
    config,
  });

  function formatBotsForClient() {
    return orchestrator.getBotsStatus().map((b) => {
      const rawCfg = db.getBotConfig(b.botId);
      return {
        ...b,
        apiKeyMasked: maskSecret(rawCfg?.api_key || ''),
      };
    });
  }

  wsHub.on('client:disconnect', () => {
    wsHub.broadcastAll({
      type: 'presence:update',
      presence: wsHub.getOnlinePresence(),
    });
  });

  function authenticateReq(req) {
    const token = parseBearerToken(req);
    return db.getSessionByToken(token);
  }

  function requireAuth(req, res) {
    const session = authenticateReq(req);
    if (!session) {
      sendJson(res, 401, { error: '请先登录' });
      return null;
    }
    return session;
  }

  const UI_HASH_FILES = ['index.html', 'styles.css', 'app.js', 'markdown.js', 'sw.js'];
  let cachedUiVersion = '';
  let publicWatcher = null;
  let publicWatchTimer = null;

  function computeUiVersion() {
    const hash = crypto.createHash('sha256');
    for (const file of UI_HASH_FILES) {
      const full = path.join(config.publicDir, file);
      if (fs.existsSync(full)) {
        hash.update(file);
        hash.update(fs.readFileSync(full));
      }
    }
    return hash.digest('hex').slice(0, 12);
  }

  cachedUiVersion = computeUiVersion();

  function notifyUiUpdate(force = false) {
    const nextVersion = computeUiVersion();
    if (!force && nextVersion === cachedUiVersion) return { changed: false, uiVersion: cachedUiVersion };
    cachedUiVersion = nextVersion;
    wsHub.broadcastAll({
      type: 'app:update',
      uiVersion: cachedUiVersion,
      appVersion: '1.2.0',
      updatedAt: new Date().toISOString(),
    });
    return { changed: true, uiVersion: cachedUiVersion };
  }

  try {
    publicWatcher = fs.watch(config.publicDir, { persistent: false }, (_eventType, filename) => {
      if (filename && !UI_HASH_FILES.includes(String(filename))) return;
      clearTimeout(publicWatchTimer);
      publicWatchTimer = setTimeout(() => {
        try { notifyUiUpdate(false); } catch {}
      }, 350);
    });
    publicWatcher.on('error', () => {});
  } catch {
    // fs.watch may be unsupported on some virtual filesystems
  }

  function renderIndexHtml(indexFile) {
    const ver = cachedUiVersion || computeUiVersion();
    let html = fs.readFileSync(indexFile, 'utf8');
    html = html.replace(/(\/(?:styles\.css|app\.js|markdown\.js|icon\.svg|avatars\/gemini\.png|avatars\/chatgpt\.png))(?:\?v=[^"']*)?/g, `$1?v=${ver}`);
    if (!html.includes('name="xingyu-ui-version"')) {
      html = html.replace('</head>', `  <meta name="xingyu-ui-version" content="${ver}">\n</head>`);
    }
    return html;
  }

  function serveStatic(req, res, pathname) {
    let rel = pathname === '/' ? '/index.html' : pathname;
    try {
      rel = decodeURIComponent(rel);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }
    const safePath = path.normalize(path.join(config.publicDir, rel));
    if (!safePath.startsWith(config.publicDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
      const indexFile = path.join(config.publicDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        const html = renderIndexHtml(indexFile);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Xingyu-UI-Version': cachedUiVersion,
        });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    if (path.basename(safePath) === 'index.html') {
      const html = renderIndexHtml(safePath);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Xingyu-UI-Version': cachedUiVersion,
      });
      res.end(html);
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-store' : 'no-cache',
    });
    fs.createReadStream(safePath).pipe(res);
  }

  function getLivePort() {
    const addr = server.address();
    return typeof addr === 'object' && addr ? addr.port : config.port;
  }

  const useTls = Boolean(config.tlsCert && config.tlsKey && fs.existsSync(config.tlsCert) && fs.existsSync(config.tlsKey));
  const serverProtocol = useTls ? 'https' : 'http';

  const requestHandler = async (req, res) => {
    const urlObj = new URL(req.url || '/', `${serverProtocol}://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';
    const requestOrigin = getRequestOrigin(req, serverProtocol);

    // CORS headers for cross-device / PWA / tunnel flexibility
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // --- Public endpoints ---
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          name: 'XingyuChat',
          version: '1.2.0',
          uiVersion: cachedUiVersion,
          protocol: serverProtocol,
          platform: `${process.platform}/${process.arch}`,
          hubHost: getHubHostInfo(),
          urls: getConnectionUrls(getLivePort(), config.publicUrl, { protocol: serverProtocol, requestOrigin }),
          localClis: config.enableLocalCli ? detectLocalClis() : null,
          onlineUsers: wsHub.getOnlinePresence().length,
          onlineNodes: wsHub.workers.size,
        });
      }

      if (method === 'GET' && pathname === '/api/qr') {
        const text = urlObj.searchParams.get('text') || '';
        if (!text || text.length > 260) {
          return sendJson(res, 400, { error: 'Invalid QR text' });
        }
        const svg = generateQrSvg(text);
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(svg);
        return;
      }

      if (method === 'GET' && pathname === '/api/bridge/download') {
        const zipPath = path.join(config.rootDir, 'dist', 'XingyuChat-Bridge.zip');
        if (!fs.existsSync(zipPath)) {
          return sendJson(res, 404, { error: '尚未构建 XingyuChat-Bridge.zip，请运行 npm run pack:bridge' });
        }
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="XingyuChat-Bridge.zip"',
        });
        fs.createReadStream(zipPath).pipe(res);
        return;
      }

      // --- Auth ---
      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const displayName = String(body.displayName || username).trim();
        const password = String(body.password || '');
        if (!/^[a-zA-Z0-9_\-\u4e00-\u9fa5]{2,24}$/.test(username)) {
          return sendJson(res, 400, { error: '用户名需为 2-24 位中英文、数字或下划线' });
        }
        if (password.length < 4) {
          return sendJson(res, 400, { error: '密码至少 4 位' });
        }
        if (db.getUserByUsername(username)) {
          return sendJson(res, 409, { error: '该用户名已存在，请直接登录' });
        }
        const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
        const user = db.createUser({
          username,
          displayName: displayName.slice(0, 32),
          passwordHash: hashPassword(password),
          avatarColor: color,
        });
        const ua = req.headers['user-agent'] || '';
        const token = generateToken('xyd');
        const session = db.createDeviceSession({
          userId: user.id,
          rawToken: token,
          deviceName: String(body.deviceName || guessDeviceName(ua)).slice(0, 48),
          deviceType: String(body.deviceType || guessDeviceType(ua)),
          userAgent: ua.slice(0, 240),
          ipAddress: getClientIp(req),
        });
        return sendJson(res, 201, { token, user, device: session });
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        const userRow = db.getUserByUsername(username);
        if (!userRow || !verifyPassword(password, userRow.password_hash)) {
          return sendJson(res, 401, { error: '用户名或密码错误' });
        }
        const ua = req.headers['user-agent'] || '';
        const token = generateToken('xyd');
        const session = db.createDeviceSession({
          userId: userRow.id,
          rawToken: token,
          deviceName: String(body.deviceName || guessDeviceName(ua)).slice(0, 48),
          deviceType: String(body.deviceType || guessDeviceType(ua)),
          userAgent: ua.slice(0, 240),
          ipAddress: getClientIp(req),
        });
        return sendJson(res, 200, {
          token,
          user: db.getUserById(userRow.id),
          device: session,
        });
      }

      if (method === 'POST' && pathname === '/api/auth/pair-redeem') {
        const body = await readJsonBody(req);
        const record = db.consumePairingCode(body.code, 'device-login');
        if (!record) {
          return sendJson(res, 400, { error: '配对码无效或已过期' });
        }
        const user = db.getUserById(record.user_id);
        if (!user) return sendJson(res, 404, { error: '用户不存在' });
        const ua = req.headers['user-agent'] || '';
        const token = generateToken('xyd');
        const session = db.createDeviceSession({
          userId: user.id,
          rawToken: token,
          deviceName: String(body.deviceName || guessDeviceName(ua)).slice(0, 48),
          deviceType: String(body.deviceType || guessDeviceType(ua)),
          userAgent: ua.slice(0, 240),
          ipAddress: getClientIp(req),
        });
        db.addAudit('user', user.id, 'device.pair_login', { deviceName: session.device_name });
        return sendJson(res, 200, { token, user, device: session });
      }

      // --- Node Pairing (called by bridge.mjs with pairing code) ---
      if (method === 'POST' && pathname === '/api/nodes/pair') {
        const body = await readJsonBody(req);
        const record = db.consumePairingCode(body.code, 'node-pair');
        if (!record) {
          return sendJson(res, 400, { error: '节点配对码无效或已过期' });
        }
        const rawToken = generateToken('xyn');
        const nodeName = String(body.name || body.hostname || 'Xingyu-Node').trim().slice(0, 48);
        const node = db.createWorkerNode({
          ownerUserId: record.user_id,
          name: nodeName,
          rawToken,
          platform: String(body.platform || ''),
          hostname: String(body.hostname || ''),
          accessPolicy: record.payload?.accessPolicy || 'room-members',
          maxConcurrent: Math.max(1, Math.min(8, Number(body.maxConcurrent || 1))),
        });
        if (body.capabilities) {
          db.updateWorkerNode(node.id, { capabilities: body.capabilities });
        }
        broadcastSystemState();
        return sendJson(res, 201, {
          nodeId: node.id,
          nodeName: node.name,
          nodeToken: rawToken,
          accessPolicy: node.accessPolicy,
        });
      }

      // --- Authenticated routes ---
      if (pathname.startsWith('/api/')) {
        const session = requireAuth(req, res);
        if (!session) return;

        if (method === 'GET' && pathname === '/api/auth/me') {
          return sendJson(res, 200, {
            user: {
              id: session.user_id,
              username: session.username,
              display_name: session.display_name,
              avatar_color: session.avatar_color,
              role: session.role,
            },
            sessionId: session.session_id,
            deviceName: session.device_name,
            deviceType: session.device_type,
            uiVersion: cachedUiVersion,
            hubHost: getHubHostInfo(),
            urls: getConnectionUrls(getLivePort(), config.publicUrl, { protocol: serverProtocol, requestOrigin }),
            bots: formatBotsForClient(),
            nodes: bridgeRouter.getNodesWithLiveStatus(),
            presence: wsHub.getOnlinePresence(),
            bridgeZipReady: fs.existsSync(path.join(config.rootDir, 'dist', 'XingyuChat-Bridge.zip')),
          });
        }

        if (method === 'POST' && pathname === '/api/auth/logout') {
          db.revokeDeviceSession(session.session_id, session.user_id);
          wsHub.disconnectSession(session.session_id);
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'GET' && pathname === '/api/devices') {
          const onlineSessionIds = new Set([...wsHub.clients].map((c) => c.meta.sessionId));
          const devices = db.listUserDevices(session.user_id).map((d) => ({
            ...d,
            current: d.id === session.session_id,
            online: onlineSessionIds.has(d.id),
          }));
          return sendJson(res, 200, { devices });
        }

        if (method === 'POST' && pathname === '/api/devices/pair-code') {
          const pair = db.createPairingCode({
            kind: 'device-login',
            userId: session.user_id,
            ttlMinutes: 10,
          });
          const urls = getConnectionUrls(getLivePort(), config.publicUrl, { protocol: serverProtocol, requestOrigin });
          const primaryUrl = urls.find((u) => u.primary)?.url || urls[0]?.url || '';
          const pairUrl = `${primaryUrl}/?pair=${pair.code}`;
          return sendJson(res, 201, { ...pair, pairUrl, urls });
        }

        const deviceDeleteMatch = pathname.match(/^\/api\/devices\/([^/]+)$/);
        if (method === 'DELETE' && deviceDeleteMatch) {
          const targetId = deviceDeleteMatch[1];
          const ok = db.revokeDeviceSession(targetId, session.user_id);
          if (ok) wsHub.disconnectSession(targetId);
          return sendJson(res, 200, { ok });
        }

        if (method === 'POST' && pathname === '/api/system/push-update') {
          if (session.role !== 'admin') {
            return sendJson(res, 403, { error: '仅管理员可主动推送更新' });
          }
          const result = notifyUiUpdate(true);
          return sendJson(res, 200, { ok: true, ...result, clients: wsHub.clients.size });
        }

        if (method === 'GET' && pathname === '/api/users') {
          return sendJson(res, 200, { users: db.listUsers() });
        }

        // --- Rooms ---
        if (method === 'GET' && pathname === '/api/rooms') {
          return sendJson(res, 200, { rooms: db.listRoomsForUser(session.user_id) });
        }

        if (method === 'POST' && pathname === '/api/rooms') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name || name.length > 48) {
            return sendJson(res, 400, { error: '房间名称需为 1-48 个字符' });
          }
          const room = db.createRoom({
            name,
            description: String(body.description || '').slice(0, 200),
            createdBy: session.user_id,
          });
          for (const c of wsHub.clients) {
            if (c.meta.userId === session.user_id && c.meta.rooms) {
              c.meta.rooms.add(room.id);
            }
          }
          wsHub.broadcastToUser(session.user_id, { type: 'room:created', room });
          return sendJson(res, 201, { room });
        }

        if (method === 'POST' && pathname === '/api/rooms/join') {
          const body = await readJsonBody(req);
          const room = db.joinRoomByCode(String(body.inviteCode || ''), session.user_id);
          if (!room) {
            return sendJson(res, 404, { error: '未找到对应邀请码的聊天室' });
          }
          for (const c of wsHub.clients) {
            if (c.meta.userId === session.user_id && c.meta.rooms) {
              c.meta.rooms.add(room.id);
            }
          }
          const sysMsg = db.createMessage({
            roomId: room.id,
            senderType: 'system',
            senderId: 'system',
            senderName: '系统',
            content: `${session.display_name} 加入了聊天室`,
          });
          wsHub.broadcastToRoom(room.id, { type: 'message:new', roomId: room.id, message: sysMsg });
          return sendJson(res, 200, { room });
        }

        const roomMembersMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/members$/);
        if (method === 'GET' && roomMembersMatch) {
          const roomId = roomMembersMatch[1];
          if (!db.isRoomMember(roomId, session.user_id)) {
            return sendJson(res, 403, { error: '无权访问该聊天室' });
          }
          return sendJson(res, 200, { members: db.getRoomMembers(roomId) });
        }

        const roomMessagesMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/messages$/);
        if (roomMessagesMatch) {
          const roomId = roomMessagesMatch[1];
          const room = db.getRoomById(roomId);
          if (!room || !db.isRoomMember(roomId, session.user_id)) {
            return sendJson(res, 403, { error: '无权访问该聊天室' });
          }

          if (method === 'GET') {
            const messages = db.listMessages(roomId, {
              limit: urlObj.searchParams.get('limit'),
              before: urlObj.searchParams.get('before'),
              search: urlObj.searchParams.get('search'),
            });
            return sendJson(res, 200, { messages });
          }

          if (method === 'DELETE') {
            if (room.created_by && room.created_by !== session.user_id && session.role !== 'admin') {
              return sendJson(res, 403, { error: '仅房主或管理员可清空历史' });
            }
            db.clearRoomMessages(roomId);
            wsHub.broadcastToRoom(roomId, { type: 'room:cleared', roomId });
            return sendJson(res, 200, { ok: true });
          }

          if (method === 'POST') {
            const body = await readJsonBody(req);
            const content = String(body.content || '').trim();
            if (!content) return sendJson(res, 400, { error: '消息不能为空' });
            if (content.length > 16000) return sendJson(res, 400, { error: '单条消息过长' });

            const userMessage = db.createMessage({
              roomId,
              senderType: 'user',
              senderId: session.user_id,
              senderName: session.display_name,
              senderAvatar: session.avatar_color,
              content,
              replyToId: body.replyToId || null,
              metadata: { deviceName: session.device_name },
            });

            wsHub.broadcastToRoom(roomId, {
              type: 'message:new',
              roomId,
              message: userMessage,
            });

            // Trigger Gemini / ChatGPT asynchronously
            orchestrator
              .handleUserMessage({
                room,
                userMessage,
                requesterUserId: session.user_id,
                explicitTargets: Array.isArray(body.targetBots) ? body.targetBots : [],
              })
              .catch(() => {});

            return sendJson(res, 201, { message: userMessage });
          }
        }

        const roomExportMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/export$/);
        if (method === 'GET' && roomExportMatch) {
          const roomId = roomExportMatch[1];
          const room = db.getRoomById(roomId);
          if (!room || !db.isRoomMember(roomId, session.user_id)) {
            return sendJson(res, 403, { error: '无权导出该聊天室' });
          }
          const messages = db.listMessages(roomId, { limit: 200 });
          const fmt = urlObj.searchParams.get('format') || 'md';
          if (fmt === 'json') {
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Disposition': `attachment; filename="${room.id}.json"`,
            });
            res.end(JSON.stringify({ room, messages }, null, 2));
            return;
          }
          const md = [
            `# ${room.name}`,
            `导出时间：${new Date().toISOString()}`,
            '',
            ...messages.map((m) => `### ${m.senderName} (${m.createdAt})\n\n${m.content}\n`),
          ].join('\n');
          res.writeHead(200, {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Disposition': `attachment; filename="${room.id}.md"`,
          });
          res.end(md);
          return;
        }

        const cancelMatch = pathname.match(/^\/api\/messages\/([^/]+)\/cancel$/);
        if (method === 'POST' && cancelMatch) {
          const cancelled = orchestrator.cancelGeneration(cancelMatch[1]);
          return sendJson(res, 200, { cancelled });
        }

        // --- Bots ---
        if (method === 'GET' && pathname === '/api/bots') {
          return sendJson(res, 200, { bots: formatBotsForClient() });
        }

        if (method === 'POST' && pathname === '/api/bots/refresh-cli') {
          if (config.enableLocalCli) detectLocalClis({ force: true });
          broadcastSystemState();
          return sendJson(res, 200, { bots: formatBotsForClient() });
        }

        const botUpdateMatch = pathname.match(/^\/api\/bots\/(gemini|chatgpt)$/);
        if (method === 'PUT' && botUpdateMatch) {
          const botId = botUpdateMatch[1];
          const body = await readJsonBody(req);
          const patch = {
            displayName: body.displayName,
            tagline: body.tagline,
            systemPrompt: body.systemPrompt,
            enabled: body.enabled,
            preferredMode: body.preferredMode,
            apiBaseUrl: body.apiBaseUrl,
            apiModel: body.apiModel,
            cliCommand: body.cliCommand,
            cliModel: body.cliModel,
            cliSandboxMode: body.cliSandboxMode,
            temperature: body.temperature,
          };
          if (body.clearApiKey) {
            patch.apiKey = '';
          } else if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
            patch.apiKey = body.apiKey.trim();
          }
          db.updateBotConfig(botId, patch);
          db.addAudit('user', session.user_id, 'bot.update', { botId, preferredMode: patch.preferredMode });
          broadcastSystemState();
          return sendJson(res, 200, { bots: formatBotsForClient() });
        }

        // --- Remote Bridge Nodes ---
        if (method === 'GET' && pathname === '/api/nodes') {
          return sendJson(res, 200, { nodes: bridgeRouter.getNodesWithLiveStatus() });
        }

        if (method === 'POST' && pathname === '/api/nodes/pair-code') {
          const body = await readJsonBody(req);
          const accessPolicy = ['only-me', 'room-members', 'specific-users'].includes(body.accessPolicy)
            ? body.accessPolicy
            : 'room-members';
          const pair = db.createPairingCode({
            kind: 'node-pair',
            userId: session.user_id,
            payload: { accessPolicy },
            ttlMinutes: 15,
          });
          const urls = getConnectionUrls(getLivePort(), config.publicUrl, { protocol: serverProtocol, requestOrigin });
          const primaryUrl = urls.find((u) => u.primary)?.url || urls[0]?.url || '';
          return sendJson(res, 201, { ...pair, hubUrl: primaryUrl, urls });
        }

        const nodeMatch = pathname.match(/^\/api\/nodes\/([^/]+)$/);
        if (nodeMatch) {
          const nodeId = nodeMatch[1];
          const node = db.getWorkerNodeById(nodeId);
          if (!node) return sendJson(res, 404, { error: '节点不存在' });
          if (node.ownerUserId !== session.user_id && session.role !== 'admin') {
            return sendJson(res, 403, { error: '仅节点所有者或管理员可操作此节点' });
          }

          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const updated = db.updateWorkerNode(nodeId, {
              name: body.name,
              accessPolicy: body.accessPolicy,
              allowedUsers: Array.isArray(body.allowedUsers) ? body.allowedUsers : undefined,
              maxConcurrent: body.maxConcurrent ? Math.max(1, Math.min(8, Number(body.maxConcurrent))) : undefined,
              paused: body.paused,
            });
            const conn = wsHub.workers.get(nodeId);
            if (conn) {
              conn.sendJson({
                type: 'hub:policy',
                accessPolicy: updated.accessPolicy,
                maxConcurrent: updated.maxConcurrent,
                paused: updated.paused,
              });
            }
            broadcastSystemState();
            return sendJson(res, 200, { node: updated });
          }

          if (method === 'DELETE') {
            db.revokeWorkerNode(nodeId);
            bridgeRouter.disconnectNode(nodeId, 'Node revoked');
            broadcastSystemState();
            return sendJson(res, 200, { ok: true });
          }
        }

        return sendJson(res, 404, { error: 'API endpoint not found' });
      }

      // Static frontend files
      serveStatic(req, res, pathname);
    } catch (err) {
      const status = err.status || 500;
      sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
  };

  const server = useTls
    ? https.createServer(
        { cert: fs.readFileSync(config.tlsCert), key: fs.readFileSync(config.tlsKey) },
        requestHandler
      )
    : http.createServer(requestHandler);

  server.on('clientError', (_err, socket) => {
    try {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      else socket.destroy();
    } catch {
      // ignore
    }
  });

  // WebSocket Upgrade Handling
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {
      try { socket.destroy(); } catch {}
    });
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/ws') {
      const token = urlObj.searchParams.get('token') || parseBearerToken(req);
      const session = db.getSessionByToken(token);
      if (!session) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const rooms = new Set(db.listRoomsForUser(session.user_id).map((r) => r.id));
      const conn = wsHub.handleUpgrade(req, socket, head, {
        kind: 'client',
        meta: {
          userId: session.user_id,
          sessionId: session.session_id,
          username: session.username,
          displayName: session.display_name,
          avatarColor: session.avatar_color,
          deviceName: session.device_name,
          deviceType: session.device_type,
          rooms,
        },
      });
      if (!conn) return;

      conn.sendJson({
        type: 'hello',
        sessionId: session.session_id,
        uiVersion: cachedUiVersion,
        hubHost: getHubHostInfo(),
        presence: wsHub.getOnlinePresence(),
        bots: formatBotsForClient(),
        nodes: bridgeRouter.getNodesWithLiveStatus(),
      });
      wsHub.broadcastAll({
        type: 'presence:update',
        presence: wsHub.getOnlinePresence(),
      });

      conn.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
        } catch {
          return;
        }
        if (msg.type === 'ping') {
          conn.sendJson({ type: 'pong', ts: msg.ts || Date.now() });
        } else if (msg.type === 'typing' && msg.roomId && conn.meta.rooms.has(msg.roomId)) {
          wsHub.broadcastToRoom(
            msg.roomId,
            {
              type: 'typing',
              roomId: msg.roomId,
              userId: conn.meta.userId,
              displayName: conn.meta.displayName,
              active: Boolean(msg.active),
            },
            (other) => other.id !== conn.id
          );
        } else if (msg.type === 'room:sync') {
          conn.meta.rooms = new Set(db.listRoomsForUser(conn.meta.userId).map((r) => r.id));
        } else if (msg.type === 'message:cancel' && msg.messageId) {
          orchestrator.cancelGeneration(msg.messageId);
        }
      });
      return;
    }

    if (pathname === '/ws/worker') {
      const token = urlObj.searchParams.get('token') || parseBearerToken(req);
      const node = db.getWorkerNodeByToken(token);
      if (!node) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const conn = wsHub.handleUpgrade(req, socket, head, {
        kind: 'worker',
        meta: { nodeId: node.id, nodeName: node.name, ownerUserId: node.ownerUserId },
      });
      if (!conn) return;
      bridgeRouter.attachWorkerSocket(conn, node);
      return;
    }

    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
  });

  async function start() {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const port = getLivePort();
    const urls = getConnectionUrls(port, config.publicUrl, { protocol: serverProtocol });
    return { port, protocol: serverProtocol, urls };
  }

  async function stop() {
    clearTimeout(publicWatchTimer);
    try { publicWatcher?.close(); } catch {}
    wsHub.closeAll();
    await new Promise((resolve) => server.close(() => resolve()));
    db.close();
  }

  return { server, db, wsHub, bridgeRouter, orchestrator, config, notifyUiUpdate, getUiVersion: () => cachedUiVersion, start, stop };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const autoOpen = process.argv.includes('--open');
  const app = createXingyuServer();
  const pidFile = path.join(app.config.dataDir, 'hub.pid');
  const writePidFile = () => {
    try {
      fs.writeFileSync(pidFile, `${process.pid}\n`, 'utf8');
    } catch {
      // ignore pid file write errors
    }
  };
  const removePidFile = () => {
    try {
      if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) {
        fs.unlinkSync(pidFile);
      }
    } catch {
      // ignore pid file cleanup errors
    }
  };
  app
    .start()
    .then(({ port, protocol, urls }) => {
      writePidFile();
      const clis = app.config.enableLocalCli ? detectLocalClis() : null;
      const localUrl = `${protocol}://127.0.0.1:${port}`;
      console.log('');
      console.log('======================================================');
      console.log('  星语聊 XingyuChat · Mac / Windows / iPhone 聊天中心');
      console.log('======================================================');
      console.log(`  运行平台 : ${process.platform}/${process.arch} | 协议: ${protocol.toUpperCase()} | 端口: ${port}`);
      for (const u of urls) {
        console.log(`  访问地址 : ${u.url}  (${u.label}${u.primary ? ' · 推荐扫码' : ''})`);
      }
      if (clis) {
        console.log(
          `  宿主机 CLI : Gemini(agy)=${clis.gemini.available ? clis.gemini.version || 'OK' : '未检测'} | ChatGPT(codex)=${clis.chatgpt.available ? clis.chatgpt.version || 'OK' : '未检测'}`
        );
      }
      console.log('  三端连接 : Mac / Windows 浏览器或 iPhone Safari 打开上方局域网/Tailscale地址');
      console.log('  iPhone   : Safari 点击底部分享按钮 ->「添加到主屏幕」即可像原生 App 一样使用');
      console.log('======================================================');
      console.log('');
      if (autoOpen) {
        openInBrowser(localUrl);
      }
    })
    .catch((err) => {
      removePidFile();
      console.error('启动失败:', err);
      process.exit(1);
    });

  process.on('uncaughtException', (err) => {
    console.error(`[XingyuChat] Uncaught exception (kept alive): ${err?.stack || err}`);
  });
  process.on('unhandledRejection', (reason) => {
    console.error(`[XingyuChat] Unhandled rejection: ${reason?.stack || reason}`);
  });

  const shutdown = () => {
    removePidFile();
    app.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
