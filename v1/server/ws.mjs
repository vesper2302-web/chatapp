import crypto from 'node:crypto';
import EventEmitter from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function encodeWsFrame(opcode, payloadBuf = Buffer.alloc(0)) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = payload.length;
  let header;

  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export function encodeClientWsFrame(opcode, payloadBuf = Buffer.alloc(0)) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = payload.length;
  const mask = crypto.randomBytes(4);
  let header;

  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

export class WebSocketConnection extends EventEmitter {
  constructor(socket, { maxPayloadBytes = 2 * 1024 * 1024, meta = {} } = {}) {
    super();
    this.id = crypto.randomUUID();
    this.socket = socket;
    this.maxPayloadBytes = maxPayloadBytes;
    this.meta = meta;
    this.closed = false;
    this.isAlive = true;
    this._buffer = Buffer.alloc(0);
    this._fragments = [];
    this._fragmentOpcode = null;

    socket.setKeepAlive?.(true, 15_000);
    socket.setNoDelay?.(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._handleClose(1006, ''));
    socket.on('error', (err) => {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      this._handleClose(1006, err?.message || 'socket error');
    });
  }

  _onData(chunk) {
    if (this.closed) return;
    this._buffer = this._buffer.length ? Buffer.concat([this._buffer, chunk]) : chunk;

    while (this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return;
        payloadLen = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return;
        const bigLen = this._buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this.close(1009, 'Message too big');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > this.maxPayloadBytes) {
        this.close(1009, 'Message too big');
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (this._buffer.length < offset + maskLen + payloadLen) return;

      let payload;
      if (masked) {
        const maskKey = this._buffer.subarray(offset, offset + 4);
        offset += 4;
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = this._buffer[offset + i] ^ maskKey[i & 3];
        }
      } else {
        payload = Buffer.from(this._buffer.subarray(offset, offset + payloadLen));
      }

      this._buffer = this._buffer.subarray(offset + payloadLen);

      if (opcode === 0x8) {
        let code = 1000;
        let reason = '';
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString('utf8');
        }
        this.close(code, reason);
        return;
      }
      if (opcode === 0x9) {
        this._writeRaw(encodeWsFrame(0xA, payload));
        continue;
      }
      if (opcode === 0xA) {
        this.isAlive = true;
        this.emit('pong');
        continue;
      }

      if (opcode !== 0x0) {
        this._fragmentOpcode = opcode;
        this._fragments = [payload];
      } else {
        if (this._fragmentOpcode === null) {
          this.close(1002, 'Unexpected continuation frame');
          return;
        }
        this._fragments.push(payload);
      }

      if (fin) {
        const full = this._fragments.length === 1 ? this._fragments[0] : Buffer.concat(this._fragments);
        const op = this._fragmentOpcode;
        this._fragments = [];
        this._fragmentOpcode = null;
        this.isAlive = true;
        if (op === 0x1) {
          this.emit('message', full.toString('utf8'));
        } else if (op === 0x2) {
          this.emit('message', full);
        }
      }
    }
  }

  _writeRaw(buf) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(buf);
      return true;
    } catch {
      return false;
    }
  }

  sendText(text) {
    return this._writeRaw(encodeWsFrame(0x1, Buffer.from(String(text), 'utf8')));
  }

  sendJson(obj) {
    return this.sendText(JSON.stringify(obj));
  }

  ping() {
    return this._writeRaw(encodeWsFrame(0x9));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const reasonBuf = Buffer.from(String(reason), 'utf8').subarray(0, 120);
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    this._writeRaw(encodeWsFrame(0x8, payload));
    try {
      this.socket.end();
    } catch {
      // ignore
    }
    this._handleClose(code, reason);
  }

  terminate() {
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
    this._handleClose(1006, 'terminated');
  }

  _handleClose(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', code, reason);
  }
}

export class WebSocketHub extends EventEmitter {
  constructor({ maxPayloadBytes = 2 * 1024 * 1024 } = {}) {
    super();
    this.maxPayloadBytes = maxPayloadBytes;
    this.clients = new Set();
    this.workers = new Map(); // nodeId -> WebSocketConnection
    this._heartbeat = setInterval(() => {
      for (const conn of [...this.clients, ...this.workers.values()]) {
        if (!conn.isAlive) {
          conn.terminate();
          continue;
        }
        conn.isAlive = false;
        conn.ping();
      }
    }, 25_000);
    this._heartbeat.unref?.();
  }

  handleUpgrade(req, socket, head, { kind = 'client', meta = {} } = {}) {
    const key = req.headers['sec-websocket-key'];
    const upgrade = (req.headers.upgrade || '').toLowerCase();
    if (!key || upgrade !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return null;
    }

    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    try {
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '',
          '',
        ].join('\r\n')
      );
    } catch {
      try { socket.destroy(); } catch {}
      return null;
    }

    const conn = new WebSocketConnection(socket, {
      maxPayloadBytes: this.maxPayloadBytes,
      meta: { ...meta, kind },
    });

    if (kind === 'client') {
      this.clients.add(conn);
      conn.on('close', () => {
        this.clients.delete(conn);
        this.emit('client:disconnect', conn);
      });
    } else if (kind === 'worker') {
      const nodeId = meta.nodeId;
      const prev = this.workers.get(nodeId);
      if (prev && prev !== conn) {
        prev.close(4000, 'Replaced by newer connection');
      }
      this.workers.set(nodeId, conn);
      conn.on('close', () => {
        if (this.workers.get(nodeId) === conn) {
          this.workers.delete(nodeId);
        }
        this.emit('worker:disconnect', conn);
      });
    }

    if (head && head.length > 0) {
      conn._onData(head);
    }

    return conn;
  }

  broadcastAll(eventObj) {
    const raw = JSON.stringify(eventObj);
    for (const c of this.clients) {
      c.sendText(raw);
    }
  }

  broadcastToRoom(roomId, eventObj, predicate = null) {
    const raw = JSON.stringify(eventObj);
    for (const c of this.clients) {
      if (predicate && !predicate(c)) continue;
      if (c.meta.rooms && !c.meta.rooms.has(roomId)) continue;
      c.sendText(raw);
    }
  }

  broadcastToUser(userId, eventObj) {
    const raw = JSON.stringify(eventObj);
    for (const c of this.clients) {
      if (c.meta.userId === userId) {
        c.sendText(raw);
      }
    }
  }

  disconnectSession(sessionId) {
    for (const c of this.clients) {
      if (c.meta.sessionId === sessionId) {
        c.close(4001, 'Session revoked');
      }
    }
  }

  getOnlinePresence() {
    const users = new Map();
    for (const c of this.clients) {
      const uid = c.meta.userId;
      if (!uid) continue;
      if (!users.has(uid)) {
        users.set(uid, {
          userId: uid,
          username: c.meta.username,
          displayName: c.meta.displayName,
          avatarColor: c.meta.avatarColor,
          devices: [],
        });
      }
      users.get(uid).devices.push({
        sessionId: c.meta.sessionId,
        deviceName: c.meta.deviceName,
        deviceType: c.meta.deviceType,
      });
    }
    return [...users.values()];
  }

  closeAll() {
    clearInterval(this._heartbeat);
    for (const c of this.clients) c.close(1001, 'Server shutting down');
    for (const w of this.workers.values()) w.close(1001, 'Server shutting down');
    this.clients.clear();
    this.workers.clear();
  }
}
