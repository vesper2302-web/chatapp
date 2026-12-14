import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createXingyuServer } from '../server/index.mjs';
import { generateQrMatrix, generateQrSvg } from '../server/utils/qr.mjs';
import { getLanAddresses, getConnectionUrls } from '../server/utils/network.mjs';
import { parseBotTriggers } from '../server/bots/orchestrator.mjs';
import { pairNode, startBridgeDaemon, verifyManifest } from '../bridge/bridge.mjs';
import { buildBridgeZip } from '../scripts/pack-bridge.mjs';
import { buildFullAppZip } from '../scripts/pack-full.mjs';

function waitForEvent(ws, predicate, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMsg);
      reject(new Error('Timed out waiting for WS event'));
    }, timeoutMs);
    const onMsg = (ev) => {
      let data;
      try { data = JSON.parse(String(ev.data)); } catch { return; }
      if (predicate(data)) {
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        resolve(data);
      }
    };
    ws.addEventListener('message', onMsg);
  });
}

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });
}

async function apiReq(baseUrl, pathname, { method = 'GET', token = '', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

test('QR code generator produces valid ISO matrix & SVG', () => {
  const url = 'http://192.168.1.42:3456/?pair=A7K9P2';
  const { version, size, modules } = generateQrMatrix(url);
  assert.ok(version >= 2 && version <= 5);
  assert.equal(size, 21 + 4 * (version - 1));
  // Top-left finder pattern border & center 3x3
  assert.equal(modules[0][0], 1);
  assert.equal(modules[3][3], 1);
  assert.equal(modules[1][1], 0);
  // Timing pattern alternation
  assert.equal(modules[6][8], 1);
  assert.equal(modules[6][9], 0);
  assert.equal(modules[6][10], 1);

  const svg = generateQrSvg(url);
  assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
  assert.ok(svg.includes('<path d="M'));
});

test('Bot trigger parser handles mentions, @both, /debate, /collab, and DM rooms', () => {
  const grp = { type: 'group' };
  const dmGem = { type: 'dm-bot', dm_bot_id: 'gemini' };
  assert.deepEqual(parseBotTriggers({ content: 'hello everyone', room: grp }).bots, []);
  assert.deepEqual(parseBotTriggers({ content: '@gemini hi', room: grp }).bots, ['gemini']);
  assert.deepEqual(parseBotTriggers({ content: '@gpt check this', room: grp }).bots, ['chatgpt']);
  assert.deepEqual(parseBotTriggers({ content: '@both compare', room: grp }).bots, ['gemini', 'chatgpt']);
  assert.equal(parseBotTriggers({ content: '/debate AI future', room: grp }).mode, 'debate');
  assert.equal(parseBotTriggers({ content: '/collab plan trip', room: grp }).mode, 'collab');
  assert.deepEqual(parseBotTriggers({ content: 'no mention needed', room: dmGem }).bots, ['gemini']);
});

test('Full E2E: multi-device sync, streaming Gemini & ChatGPT APIs, /debate relay, and Bridge Node access control', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyuchat-e2e-'));

  // 1. Start mock upstream SSE server for Gemini + OpenAI APIs
  let lastOpenAiRequestMessages = [];
  const mockAiServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (req.url.includes(':streamGenerateContent')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Gemini流式第一段，' }] } }] })}\n\n`);
        setTimeout(() => {
          res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: '这里是创意方案结论。' }] } }] })}\n\n`);
          res.end();
        }, 25);
        return;
      }
      if (req.url.endsWith('/chat/completions')) {
        lastOpenAiRequestMessages = body.messages || [];
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ChatGPT严谨补充：' } }] })}\n\n`);
        setTimeout(() => {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '落地清单已完成。' } }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        }, 25);
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => mockAiServer.listen(0, '127.0.0.1', r));
  const mockAiPort = mockAiServer.address().port;
  const mockAiBase = `http://127.0.0.1:${mockAiPort}`;

  // 2. Start XingyuChat Hub
  const hub = createXingyuServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: path.join(tmpDir, 'data'),
    runsDir: path.join(tmpDir, 'runs'),
    enableLocalCli: false,
  });
  const { port } = await hub.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;

  let wsA1, wsA2, wsB, bridgeDaemon;

  try {
    // Health & QR endpoint
    const health = await apiReq(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const qrRes = await apiReq(baseUrl, `/api/qr?text=${encodeURIComponent(baseUrl)}`);
    assert.equal(qrRes.status, 200);
    assert.ok(qrRes.text.includes('<svg'));

    // Register User A (admin) & User B (member)
    const regA = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'alice', displayName: 'Alice', password: 'password1', deviceName: 'Alice-PC' },
    });
    assert.equal(regA.status, 201);
    assert.equal(regA.json.user.role, 'admin');
    const tokenA1 = regA.json.token;

    const regB = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'bob', displayName: 'Bob', password: 'password2', deviceName: 'Bob-Mac' },
    });
    assert.equal(regB.status, 201);
    assert.equal(regB.json.user.role, 'member');
    const tokenB = regB.json.token;

    // Cross-device QR pairing for Alice's phone
    const pairCodeRes = await apiReq(baseUrl, '/api/devices/pair-code', { method: 'POST', token: tokenA1 });
    assert.equal(pairCodeRes.status, 201);
    assert.equal(pairCodeRes.json.code.length, 6);

    const redeemRes = await apiReq(baseUrl, '/api/auth/pair-redeem', {
      method: 'POST',
      body: { code: pairCodeRes.json.code, deviceName: 'Alice-iPhone', deviceType: 'mobile' },
    });
    assert.equal(redeemRes.status, 200);
    assert.equal(redeemRes.json.user.username, 'alice');
    const tokenA2 = redeemRes.json.token;
    const phoneSessionId = redeemRes.json.device.id;

    // Connect 3 WebSocket clients (Alice PC, Alice iPhone, Bob Mac)
    wsA1 = await openWs(`${wsBase}/ws?token=${encodeURIComponent(tokenA1)}`);
    wsA2 = await openWs(`${wsBase}/ws?token=${encodeURIComponent(tokenA2)}`);
    wsB = await openWs(`${wsBase}/ws?token=${encodeURIComponent(tokenB)}`);

    // Verify custom room creation + invite code join + multi-device real-time message delivery
    const roomRes = await apiReq(baseUrl, '/api/rooms', {
      method: 'POST',
      token: tokenA1,
      body: { name: 'AI 协作实验室', description: '双 Bot 实测' },
    });
    assert.equal(roomRes.status, 201);
    const room = roomRes.json.room;

    const joinRes = await apiReq(baseUrl, '/api/rooms/join', {
      method: 'POST',
      token: tokenB,
      body: { inviteCode: room.invite_code },
    });
    assert.equal(joinRes.status, 200);

    const pPhoneRecv = waitForEvent(wsA2, (e) => e.type === 'message:new' && e.message.content === '多设备同步测试消息');
    const pBobRecv = waitForEvent(wsB, (e) => e.type === 'message:new' && e.message.content === '多设备同步测试消息');
    await apiReq(baseUrl, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      token: tokenA1,
      body: { content: '多设备同步测试消息' },
    });
    await Promise.all([pPhoneRecv, pBobRecv]);

    // Configure Gemini & ChatGPT bots to mock streaming APIs and confirm secret masking
    await apiReq(baseUrl, '/api/bots/gemini', {
      method: 'PUT',
      token: tokenA1,
      body: { preferredMode: 'api', apiKey: 'AIza-secret-gemini-key-9999', apiBaseUrl: mockAiBase, apiModel: 'gemini-2.5-flash' },
    });
    await apiReq(baseUrl, '/api/bots/chatgpt', {
      method: 'PUT',
      token: tokenA1,
      body: { preferredMode: 'api', apiKey: 'sk-secret-openai-key-8888', apiBaseUrl: mockAiBase, apiModel: 'gpt-4o-mini' },
    });

    const botsRes = await apiReq(baseUrl, '/api/bots', { token: tokenA1 });
    const gemCfg = botsRes.json.bots.find((b) => b.botId === 'gemini');
    assert.equal(gemCfg.hasApiKey, true);
    assert.ok(!JSON.stringify(botsRes.json).includes('secret-gemini-key'));
    assert.ok(gemCfg.apiKeyMasked.includes('••••'));

    // Test @both parallel streaming
    const pGemDone = waitForEvent(wsA1, (e) => e.type === 'message:update' && e.message.senderId === 'gemini' && e.message.status === 'done');
    const pGptDone = waitForEvent(wsA1, (e) => e.type === 'message:update' && e.message.senderId === 'chatgpt' && e.message.status === 'done');
    await apiReq(baseUrl, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      token: tokenA1,
      body: { content: '@both 请对比一下架构方案' },
    });
    const [gemEv, gptEv] = await Promise.all([pGemDone, pGptDone]);
    assert.equal(gemEv.message.content, 'Gemini流式第一段，这里是创意方案结论。');
    assert.equal(gptEv.message.content, 'ChatGPT严谨补充：落地清单已完成。');

    // Test /debate relay: ChatGPT must see Gemini's preceding argument in its messages payload
    const pDebateGpt = waitForEvent(wsA1, (e) => e.type === 'message:update' && e.message.senderId === 'chatgpt' && e.message.status === 'done');
    await apiReq(baseUrl, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      token: tokenA1,
      body: { content: '/debate 本地部署还是云端托管更好？' },
    });
    await pDebateGpt;
    const sawGeminiArg = lastOpenAiRequestMessages.some((m) => String(m.content).includes('Gemini流式第一段'));
    assert.equal(sawGeminiArg, true, 'ChatGPT in /debate should receive Gemini opening response');

    // Test DM room auto-reply without @mention
    const pDmDone = waitForEvent(wsA1, (e) => e.type === 'message:update' && e.roomId === 'room-dm-gemini' && e.message.status === 'done');
    await apiReq(baseUrl, '/api/rooms/room-dm-gemini/messages', {
      method: 'POST',
      token: tokenA1,
      body: { content: '私聊不需要艾特' },
    });
    const dmEv = await pDmDone;
    assert.equal(dmEv.message.senderId, 'gemini');

    // Export Markdown & Search
    const exportRes = await apiReq(baseUrl, `/api/rooms/${room.id}/export?format=md`, { token: tokenA1 });
    assert.equal(exportRes.status, 200);
    assert.ok(exportRes.text.includes('AI 协作实验室'));

    const searchRes = await apiReq(baseUrl, `/api/rooms/${room.id}/messages?search=${encodeURIComponent('多设备同步')}`, { token: tokenA1 });
    assert.equal(searchRes.json.messages.length, 1);

    // 3. Test Portable Bridge Node pairing, live execution & Only-Me access control
    const nodePair = await apiReq(baseUrl, '/api/nodes/pair-code', {
      method: 'POST',
      token: tokenA1,
      body: { accessPolicy: 'only-me' },
    });
    assert.equal(nodePair.status, 201);

    const bridgeCfgPath = path.join(tmpDir, 'bridge.config.json');
    const paired = await pairNode({
      hubUrl: baseUrl,
      code: nodePair.json.code,
      name: 'Alice-Workstation',
      mock: true,
      configPath: bridgeCfgPath,
    });
    assert.equal(paired.nodeName, 'Alice-Workstation');

    await new Promise((resolve) => {
      bridgeDaemon = startBridgeDaemon({
        configPath: bridgeCfgPath,
        mock: true,
        onReady: resolve,
      });
    });
    // Allow hub to process worker:hello
    await new Promise((r) => setTimeout(r, 80));

    const nodesRes = await apiReq(baseUrl, '/api/nodes', { token: tokenA1 });
    const myNode = nodesRes.json.nodes.find((n) => n.id === paired.nodeId);
    assert.equal(myNode.online, true);
    assert.equal(myNode.capabilities.gemini.available, true);

    // Switch Gemini bot to bridge-only mode
    await apiReq(baseUrl, '/api/bots/gemini', {
      method: 'PUT',
      token: tokenA1,
      body: { preferredMode: 'bridge' },
    });

    // Bob should be denied on Alice's 'only-me' node
    const pBobErr = waitForEvent(wsB, (e) => e.type === 'message:update' && e.message.senderId === 'gemini' && e.message.status === 'error');
    await apiReq(baseUrl, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      token: tokenB,
      body: { content: '@gemini bob trying private node' },
    });
    await pBobErr;

    // Alice (owner) succeeds on her 'only-me' node
    const pAliceBridge = waitForEvent(wsA1, (e) => e.type === 'message:update' && e.message.senderId === 'gemini' && e.message.status === 'done');
    await apiReq(baseUrl, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      token: tokenA1,
      body: { content: '@gemini alice bridge test' },
    });
    const bridgeEv = await pAliceBridge;
    assert.equal(bridgeEv.message.metadata.provider, 'bridge');
    assert.equal(bridgeEv.message.metadata.nodeName, 'Alice-Workstation');
    assert.ok(bridgeEv.message.content.includes('[Bridge Mock gemini]'));

    // Change node policy to room-members -> now Bob succeeds!
    await apiReq(baseUrl, `/api/nodes/${paired.nodeId}`, {
      method: 'PATCH',
      token: tokenA1,
      body: { accessPolicy: 'room-members' },
    });
    const pBobBridge = waitForEvent(wsB, (e) => e.type === 'message:update' && e.message.senderId === 'gemini' && e.message.status === 'done');
    await apiReq(baseUrl, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      token: tokenB,
      body: { content: '@gemini bob now allowed' },
    });
    const bobBridgeEv = await pBobBridge;
    assert.equal(bobBridgeEv.message.metadata.provider, 'bridge');

    // Revoke Alice's phone session -> phone WS should close & token rejected
    const phoneClosed = new Promise((resolve) => wsA2.addEventListener('close', (ev) => resolve(ev.code), { once: true }));
    await apiReq(baseUrl, `/api/devices/${phoneSessionId}`, { method: 'DELETE', token: tokenA1 });
    const closeCode = await phoneClosed;
    assert.equal(closeCode, 4001);
    const revokedCheck = await apiReq(baseUrl, '/api/auth/me', { token: tokenA2 });
    assert.equal(revokedCheck.status, 401);
  } finally {
    bridgeDaemon?.stop();
    try { wsA1?.close(); } catch {}
    try { wsA2?.close(); } catch {}
    try { wsB?.close(); } catch {}
    await hub.stop();
    await new Promise((r) => mockAiServer.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Bridge ZIP packager preserves macOS Unix +x permissions, LF/CRLF EOLs, & SHA-256 tamper detection', () => {
  const { zipPath, stageDir, size } = buildBridgeZip();
  assert.ok(fs.existsSync(zipPath));
  assert.ok(size > 1000);

  // Verify staged launcher line endings for Mac (LF) and Windows (CRLF)
  const macCmd = fs.readFileSync(path.join(stageDir, 'Start-Mac.command'), 'utf8');
  const macSh = fs.readFileSync(path.join(stageDir, 'start.sh'), 'utf8');
  const winCmd = fs.readFileSync(path.join(stageDir, 'Start.cmd'), 'utf8');
  assert.equal(macCmd.includes('\r'), false, 'Start-Mac.command must use pure LF for macOS');
  assert.equal(macSh.includes('\r'), false, 'start.sh must use pure LF for macOS/Linux');
  assert.equal(winCmd.includes('\r\n'), true, 'Start.cmd must use CRLF for Windows');

  // Parse ZIP Central Directory headers to confirm Unix 0755 executable bits for macOS scripts
  const zipBuf = fs.readFileSync(zipPath);
  const modesByName = new Map();
  for (let i = 0; i < zipBuf.length - 46; i++) {
    if (zipBuf.readUInt32LE(i) === 0x02014b50) {
      const versionMadeBy = zipBuf.readUInt16LE(i + 4);
      const nameLen = zipBuf.readUInt16LE(i + 28);
      const extAttrs = zipBuf.readUInt32LE(i + 38);
      const name = zipBuf.subarray(i + 46, i + 46 + nameLen).toString('utf8');
      modesByName.set(name, { versionMadeBy, unixMode: (extAttrs >>> 16) & 0xffff });
    }
  }
  assert.equal(modesByName.get('Start-Mac.command')?.versionMadeBy, 0x031e);
  assert.equal(modesByName.get('Start-Mac.command')?.unixMode, 0o100755);
  assert.equal(modesByName.get('start.sh')?.unixMode, 0o100755);
  assert.equal(modesByName.get('bridge.mjs')?.unixMode, 0o100755);
  assert.equal(modesByName.get('Start.cmd')?.unixMode, 0o100644);
  assert.equal(modesByName.get('manifest.sha256')?.unixMode, 0o100644);

  const okCheck = verifyManifest(stageDir);
  assert.equal(okCheck.checked, true);
  assert.equal(okCheck.ok, true);

  // Tamper check on a temporary copy
  const tamperDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyu-tamper-'));
  try {
    for (const f of fs.readdirSync(stageDir)) {
      fs.copyFileSync(path.join(stageDir, f), path.join(tamperDir, f));
    }
    fs.appendFileSync(path.join(tamperDir, 'bridge.mjs'), '\n// tampered\n');
    const badCheck = verifyManifest(tamperDir);
    assert.equal(badCheck.ok, false);
    assert.ok(badCheck.failures.some((x) => x.includes('bridge.mjs')));
  } finally {
    fs.rmSync(tamperDir, { recursive: true, force: true });
  }
});

test('Cross-platform network discovery prioritizes Wi-Fi/Ethernet & Tailscale over WSL/virtual adapters', () => {
  const fakeIfaces = {
    'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.24.16.1' }],
    'VMware Network Adapter VMnet8': [{ family: 'IPv4', internal: false, address: '192.168.184.1' }],
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.88' }],
    'Tailscale': [{ family: 'IPv4', internal: false, address: '100.92.14.8' }],
    'Ethernet 2': [{ family: 'IPv4', internal: false, address: '169.254.12.34' }],
  };
  const ranked = getLanAddresses(fakeIfaces);
  assert.equal(ranked.some((a) => a.address.startsWith('169.254.')), false, 'APIPA 169.254.* must be excluded');
  assert.equal(ranked[0].address, '192.168.1.88', 'Physical Wi-Fi LAN should rank first');
  assert.equal(ranked[1].kind, 'vpn', 'Tailscale CGNAT should rank ahead of virtual switches');
  assert.equal(ranked[ranked.length - 1].kind, 'virtual');

  const urls = getConnectionUrls(3456, '', { protocol: 'https', requestOrigin: 'https://chat.example.com' });
  assert.equal(urls[0].url, 'https://chat.example.com');
  assert.equal(urls[0].primary, true);
  assert.ok(urls.some((u) => u.kind === 'mdns' && u.url.endsWith('.local:3456')));
});

test('iPhone / Mac / Windows PWA assets, WS ping/pong wake keepalive, and UA detection work end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyuchat-xplat-'));
  const hub = createXingyuServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: path.join(tmpDir, 'data'),
    runsDir: path.join(tmpDir, 'runs'),
    enableLocalCli: false,
  });
  const { port } = await hub.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;
  let ws;
  try {
    // Verify HTML has iOS Safari PWA tags
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('apple-mobile-web-app-capable'));
    assert.ok(html.includes('apple-touch-icon.png'));
    assert.ok(html.includes('viewport-fit=cover'));
    assert.ok(html.includes('enterkeyhint="send"'));

    // Verify real PNG icons (magic bytes 89 50 4E 47 0D 0A 1A 0A)
    for (const iconPath of ['/apple-touch-icon.png', '/icon-192.png', '/icon-512.png']) {
      const r = await fetch(`${baseUrl}${iconPath}`);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'image/png');
      const buf = Buffer.from(await r.arrayBuffer());
      assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    }

    // Verify manifest lists PNG icons
    const manifestRes = await fetch(`${baseUrl}/manifest.json`);
    const manifest = await manifestRes.json();
    assert.ok(manifest.icons.some((i) => i.src === '/icon-192.png' && i.type === 'image/png'));
    assert.ok(manifest.icons.some((i) => i.src === '/icon-512.png' && i.type === 'image/png'));

    // Register with iPhone UA and confirm WS ping/pong
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
      },
      body: JSON.stringify({ username: 'iosuser', password: 'password1' }),
    });
    assert.equal(reg.status, 201);
    const regData = await reg.json();
    assert.equal(regData.device.device_name, 'iPhone');
    assert.equal(regData.device.device_type, 'iphone');

    // Verify hubHost metadata, OTA uiVersion, and ambient OPENAI_API_KEY isolation
    const health = await apiReq(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.ok(health.json.hubHost?.label.includes('主机'));
    assert.ok(typeof health.json.uiVersion === 'string' && health.json.uiVersion.length === 12);
    assert.ok(html.includes(`name="xingyu-ui-version" content="${health.json.uiVersion}"`));

    const meRes = await apiReq(baseUrl, '/api/auth/me', { token: regData.token });
    assert.equal(meRes.status, 200);
    assert.ok(meRes.json.hubHost?.hostname);
    const gptBot = meRes.json.bots.find((b) => b.botId === 'chatgpt');
    assert.equal(gptBot.hasApiKey, false, 'Ambient OPENAI_API_KEY must not auto-hijack ChatGPT');

    ws = await openWs(`${wsBase}/ws?token=${encodeURIComponent(regData.token)}`);
    const pongPromise = waitForEvent(ws, (e) => e.type === 'pong' && e.ts === 123456);
    ws.send(JSON.stringify({ type: 'ping', ts: 123456 }));
    const pong = await pongPromise;
    assert.equal(pong.type, 'pong');

    // Verify real-time OTA push update broadcast to Mac / iPhone clients
    const updatePromise = waitForEvent(ws, (e) => e.type === 'app:update' && e.uiVersion === health.json.uiVersion);
    const pushRes = await apiReq(baseUrl, '/api/system/push-update', { method: 'POST', token: regData.token });
    assert.equal(pushRes.status, 200);
    const updateEv = await updatePromise;
    assert.equal(updateEv.uiVersion, health.json.uiVersion);

    // Simulate abrupt client TCP ECONNRESET (e.g. Mac Cmd+R or iPhone screen lock) and ensure Hub does not crash
    const serverConn = [...hub.wsHub.clients][0];
    assert.ok(serverConn, 'Server should track active WS client');
    const errReset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    serverConn.socket.emit('error', errReset);
    await new Promise((r) => setTimeout(r, 30));
    const afterResetHealth = await apiReq(baseUrl, '/api/health');
    assert.equal(afterResetHealth.status, 200, 'Hub must stay alive after client ECONNRESET');
  } finally {
    try { ws?.close(); } catch {}
    await hub.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Full app ZIP packager bundles Mac/Win/iPhone app with Unix +x permissions and excludes runtime secrets', () => {
  const { zipPath, count, size } = buildFullAppZip();
  assert.ok(fs.existsSync(zipPath));
  assert.ok(count >= 25);
  assert.ok(size > 10000);

  const zipBuf = fs.readFileSync(zipPath);
  const entries = new Map();
  for (let i = 0; i < zipBuf.length - 46; i++) {
    if (zipBuf.readUInt32LE(i) === 0x02014b50) {
      const nameLen = zipBuf.readUInt16LE(i + 28);
      const extAttrs = zipBuf.readUInt32LE(i + 38);
      const name = zipBuf.subarray(i + 46, i + 46 + nameLen).toString('utf8');
      entries.set(name, (extAttrs >>> 16) & 0xffff);
    }
  }
  assert.equal(entries.get('XingyuChat/Setup-Mac.command'), 0o100755);
  assert.equal(entries.get('XingyuChat/Start-Hub.command'), 0o100755);
  assert.equal(entries.get('XingyuChat/bridge/Start-Mac.command'), 0o100755);
  assert.ok(entries.has('XingyuChat/server/index.mjs'));
  assert.ok(entries.has('XingyuChat/public/apple-touch-icon.png'));
  assert.equal(entries.has('XingyuChat/Xingyu-Windows-x64.zip'), false);
});
