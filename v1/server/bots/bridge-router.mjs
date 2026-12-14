import crypto from 'node:crypto';

export class BridgeRouter {
  constructor({ db, wsHub, onNodeStateChange }) {
    this.db = db;
    this.wsHub = wsHub;
    this.onNodeStateChange = onNodeStateChange;
    this.pendingJobs = new Map(); // jobId -> { nodeId, onChunk, resolve, reject, timer }
    this.nodeActiveCounts = new Map(); // nodeId -> number

    wsHub.on('worker:disconnect', (conn) => {
      const nodeId = conn.meta.nodeId;
      for (const [jobId, job] of this.pendingJobs.entries()) {
        if (job.nodeId === nodeId) {
          clearTimeout(job.timer);
          this.pendingJobs.delete(jobId);
          job.reject(new Error(`远程节点 ${conn.meta.nodeName || nodeId} 已离线`));
        }
      }
      this.nodeActiveCounts.delete(nodeId);
      this.onNodeStateChange?.();
    });
  }

  attachWorkerSocket(conn, node) {
    conn.meta.nodeId = node.id;
    conn.meta.nodeName = node.name;
    conn.meta.ownerUserId = node.ownerUserId;
    this.nodeActiveCounts.set(node.id, 0);
    this.db.updateWorkerNode(node.id, { lastSeenAt: new Date().toISOString() });

    conn.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
      } catch {
        return;
      }
      this._handleWorkerMessage(conn, node.id, msg);
    });

    conn.sendJson({
      type: 'hub:welcome',
      nodeId: node.id,
      nodeName: node.name,
      accessPolicy: node.accessPolicy,
      maxConcurrent: node.maxConcurrent,
      paused: node.paused,
    });
    this.onNodeStateChange?.();
  }

  _handleWorkerMessage(conn, nodeId, msg) {
    if (msg.type === 'worker:hello' || msg.type === 'worker:status') {
      const updated = this.db.updateWorkerNode(nodeId, {
        platform: msg.platform || undefined,
        hostname: msg.hostname || undefined,
        capabilities: msg.capabilities || undefined,
        maxConcurrent: msg.maxConcurrent ? Number(msg.maxConcurrent) : undefined,
        paused: msg.paused !== undefined ? Boolean(msg.paused) : undefined,
        lastSeenAt: new Date().toISOString(),
      });
      if (updated) conn.meta.nodeName = updated.name;
      this.onNodeStateChange?.();
      return;
    }

    if (msg.type === 'worker:chunk') {
      const job = this.pendingJobs.get(msg.jobId);
      if (job && typeof msg.delta === 'string') {
        job.accumulated += msg.delta;
        job.onChunk?.(msg.delta);
      }
      return;
    }

    if (msg.type === 'worker:done') {
      const job = this.pendingJobs.get(msg.jobId);
      if (!job) return;
      clearTimeout(job.timer);
      this.pendingJobs.delete(msg.jobId);
      this._decActive(nodeId);
      this.db.incrementWorkerTasks(nodeId);
      const finalText = typeof msg.text === 'string' && msg.text.length > 0 ? msg.text : job.accumulated;
      job.resolve({
        text: finalText.trim(),
        provider: 'bridge',
        model: msg.model || job.botId,
        nodeId,
        nodeName: job.nodeName,
      });
      this.onNodeStateChange?.();
      return;
    }

    if (msg.type === 'worker:error') {
      const job = this.pendingJobs.get(msg.jobId);
      if (!job) return;
      clearTimeout(job.timer);
      this.pendingJobs.delete(msg.jobId);
      this._decActive(nodeId);
      job.reject(new Error(msg.error || '远程节点执行失败'));
      this.onNodeStateChange?.();
    }
  }

  _decActive(nodeId) {
    const cur = this.nodeActiveCounts.get(nodeId) || 0;
    this.nodeActiveCounts.set(nodeId, Math.max(0, cur - 1));
  }

  getNodesWithLiveStatus() {
    return this.db.listWorkerNodes().map((node) => ({
      ...node,
      online: this.wsHub.workers.has(node.id),
      activeJobs: this.nodeActiveCounts.get(node.id) || 0,
    }));
  }

  pickEligibleNode({ botId, requesterUserId }) {
    const nodes = this.getNodesWithLiveStatus().filter((n) => {
      if (!n.online || n.paused) return false;
      const cap = n.capabilities?.[botId];
      if (!cap || !cap.available) return false;
      if (n.activeJobs >= (n.maxConcurrent || 1)) return false;

      if (n.accessPolicy === 'only-me') {
        return requesterUserId === n.ownerUserId;
      }
      if (n.accessPolicy === 'specific-users') {
        return (
          requesterUserId === n.ownerUserId ||
          (Array.isArray(n.allowedUsers) && n.allowedUsers.includes(requesterUserId))
        );
      }
      return true; // 'room-members'
    });

    if (nodes.length === 0) return null;
    nodes.sort((a, b) => a.activeJobs - b.activeJobs);
    return nodes[0];
  }

  async runOnNode({ node, botId, botConfig, prompt, roomName, requesterName, timeoutMs = 120_000, signal, onChunk }) {
    const conn = this.wsHub.workers.get(node.id);
    if (!conn || conn.closed) {
      throw new Error(`远程节点 ${node.name} 未连接`);
    }

    const jobId = `job-${crypto.randomUUID().slice(0, 12)}`;
    const active = (this.nodeActiveCounts.get(node.id) || 0) + 1;
    this.nodeActiveCounts.set(node.id, active);
    this.onNodeStateChange?.();

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };

      const onAbort = () => {
        if (!this.pendingJobs.has(jobId)) return;
        this.pendingJobs.delete(jobId);
        this._decActive(node.id);
        conn.sendJson({ type: 'worker:cancel', jobId });
        cleanup();
        this.onNodeStateChange?.();
        reject(new Error('已停止生成'));
      };

      const timer = setTimeout(() => {
        if (!this.pendingJobs.has(jobId)) return;
        this.pendingJobs.delete(jobId);
        this._decActive(node.id);
        conn.sendJson({ type: 'worker:cancel', jobId });
        cleanup();
        this.onNodeStateChange?.();
        reject(new Error(`远程节点 ${node.name} 响应超时`));
      }, timeoutMs);

      signal?.addEventListener('abort', onAbort, { once: true });

      this.pendingJobs.set(jobId, {
        nodeId: node.id,
        nodeName: node.name,
        botId,
        accumulated: '',
        onChunk,
        timer,
        resolve: (res) => {
          cleanup();
          resolve(res);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });

      const ok = conn.sendJson({
        type: 'worker:job',
        jobId,
        botId,
        prompt,
        cliModel: botConfig.cli_model || '',
        roomName,
        requesterName,
        timeoutMs,
      });

      if (!ok) {
        this.pendingJobs.delete(jobId);
        this._decActive(node.id);
        cleanup();
        reject(new Error(`无法向节点 ${node.name} 下发任务`));
      }
    });
  }

  disconnectNode(nodeId, reason = 'Disconnected by owner') {
    const conn = this.wsHub.workers.get(nodeId);
    if (conn) conn.close(4002, reason);
  }
}
