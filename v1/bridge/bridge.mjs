#!/usr/bin/env node
// XingyuChat Portable Bridge Node (Zero external dependencies, Node.js >= 22)
// Connects local agy (Gemini) and codex (ChatGPT) CLIs to any XingyuChat Hub over WebSocket.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_PATH = path.join(__dirname, 'bridge.config.json');
const MANIFEST_PATH = path.join(__dirname, 'manifest.sha256');
const RUNS_DIR = path.join(__dirname, 'runs');

function parseArgs(argv) {
  const cmd = argv[0] || 'status';
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return { cmd, flags };
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toUpperCase();
}

export function verifyManifest(dir = __dirname) {
  const manifestFile = path.join(dir, 'manifest.sha256');
  if (!fs.existsSync(manifestFile)) {
    return { checked: false, ok: true, details: 'No manifest.sha256 found (dev checkout)' };
  }
  const lines = fs
    .readFileSync(manifestFile, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const failures = [];
  for (const line of lines) {
    const match = line.match(/^([A-Fa-f0-9]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const [, expected, relName] = match;
    const full = path.join(dir, relName.trim());
    if (!fs.existsSync(full)) {
      failures.push(`${relName}: missing`);
      continue;
    }
    const actual = sha256File(full);
    if (actual !== expected.toUpperCase()) {
      failures.push(`${relName}: hash mismatch`);
    }
  }
  return { checked: true, ok: failures.length === 0, failures };
}

function buildCliEnv(baseEnv = process.env) {
  if (process.platform === 'win32') {
    return { ...baseEnv, NO_COLOR: '1' };
  }
  const home = os.homedir();
  const currentParts = String(baseEnv.PATH || '').split(':').filter(Boolean);
  const extraDirs = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.fnm', 'current', 'bin'),
    path.join(home, '.asdf', 'shims'),
    '/Applications/Antigravity.app/Contents/Resources/app/bin',
  ];
  const nvmDir = path.join(home, '.nvm', 'versions', 'node');
  try {
    if (fs.existsSync(nvmDir)) {
      const versions = fs.readdirSync(nvmDir).filter((d) => d.startsWith('v')).sort().reverse();
      if (versions[0]) extraDirs.unshift(path.join(nvmDir, versions[0], 'bin'));
    }
  } catch {}
  const merged = [...currentParts];
  for (const dir of extraDirs) {
    if (!merged.includes(dir) && fs.existsSync(dir)) merged.push(dir);
  }
  return { ...baseEnv, PATH: merged.join(':'), NO_COLOR: '1' };
}

function resolveCommand(cmd) {
  const env = buildCliEnv();
  try {
    const finder = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(finder, [cmd], {
      encoding: 'utf8',
      timeout: 4000,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const lines = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!lines.length) return null;
    if (process.platform === 'win32') {
      return (
        lines.find((p) => p.toLowerCase().endsWith('.exe')) ||
        lines.find((p) => p.toLowerCase().endsWith('.cmd')) ||
        lines[0]
      );
    }
    return lines[0];
  } catch {
    return null;
  }
}

function probeVersion(binPath) {
  if (!binPath) return '';
  const env = buildCliEnv();
  try {
    const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath);
    const out = isCmd
      ? execFileSync('cmd.exe', ['/d', '/c', binPath, '--version'], {
          encoding: 'utf8',
          timeout: 5000,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : execFileSync(binPath, ['--version'], {
          encoding: 'utf8',
          timeout: 5000,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
    return out.trim().split(/\r?\n/)[0] || '';
  } catch {
    return '';
  }
}

export function detectCapabilities({ mock = false } = {}) {
  if (mock) {
    return {
      gemini: { command: 'agy', available: true, path: 'mock', version: 'mock-gemini' },
      chatgpt: { command: 'codex', available: true, path: 'mock', version: 'mock-chatgpt' },
    };
  }
  const agy = resolveCommand('agy');
  const codex = resolveCommand('codex');
  return {
    gemini: { command: 'agy', available: Boolean(agy), path: agy || '', version: probeVersion(agy) },
    chatgpt: { command: 'codex', available: Boolean(codex), path: codex || '', version: probeVersion(codex) },
  };
}

function loadBridgeConfig(configPath = CONFIG_PATH) {
  if (!fs.existsSync(configPath)) return null;
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

function saveBridgeConfig(cfg, configPath = CONFIG_PATH) {
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf8');
}

function runCliTask({ botId, prompt, cliModel = '', timeoutMs = 120_000, mock = false, onChunk }) {
  if (mock) {
    let cancelled = false;
    let timer;
    const promise = new Promise((resolve, reject) => {
      const reply = `[Bridge Mock ${botId}] Received: ${prompt.slice(-120).trim()}`;
      timer = setTimeout(() => {
        if (cancelled) return;
        onChunk?.(reply);
        resolve({ text: reply, model: `mock-${botId}` });
      }, 60);
    });
    return {
      promise,
      cancel: () => {
        cancelled = true;
        clearTimeout(timer);
      },
    };
  }

  const caps = detectCapabilities();
  const cap = caps[botId];
  if (!cap?.available || !cap.path) {
    return {
      promise: Promise.reject(new Error(`本机未安装 ${botId === 'gemini' ? 'agy' : 'codex'} CLI`)),
      cancel: () => {},
    };
  }

  fs.mkdirSync(RUNS_DIR, { recursive: true });
  const taskDir = path.join(RUNS_DIR, `task-${crypto.randomUUID().slice(0, 12)}`);
  fs.mkdirSync(taskDir, { recursive: true });
  const codexOut = path.join(taskDir, 'codex-last.txt');

  const isGemini = botId === 'gemini';
  const args = isGemini
    ? ['--output-format', 'text', '--sandbox', '--disable-slash-commands', ...(cliModel ? ['--model', cliModel] : []), '-p', prompt]
    : ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '-C', taskDir, '-o', codexOut, ...(cliModel ? ['-m', cliModel] : []), '-'];

  const isWinScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cap.path);
  const spawnCmd = isWinScript ? 'cmd.exe' : cap.path;
  const spawnArgs = isWinScript ? ['/d', '/c', cap.path, ...args] : args;

  let child;
  let settled = false;
  let timer;

  const cleanup = () => {
    clearTimeout(timer);
    try { fs.rmSync(taskDir, { recursive: true, force: true }); } catch {}
  };

  const killChild = () => {
    if (!child) return;
    try {
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } else if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          child.kill('SIGTERM');
        }
      }
    } catch {}
  };

  const promise = new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child = spawn(spawnCmd, spawnArgs, {
      cwd: taskDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: buildCliEnv(),
    });

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killChild();
      cleanup();
      reject(new Error(`执行超时 (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      const str = chunk.toString('utf8');
      stdout += str;
      if (isGemini && str) onChunk?.(str);
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      let finalText = stdout.trim();
      if (!isGemini && fs.existsSync(codexOut)) {
        const last = fs.readFileSync(codexOut, 'utf8').trim();
        if (last) {
          finalText = last;
          onChunk?.(last);
        }
      }
      cleanup();
      if (code !== 0 && !finalText) {
        reject(new Error(`CLI 退出码 ${code}: ${(stderr || stdout).trim().slice(0, 300)}`));
        return;
      }
      resolve({ text: finalText || '（模型未返回正文）', model: cliModel || cap.command });
    });

    try {
      if (!isGemini) {
        child.stdin.write(prompt, 'utf8');
      }
      child.stdin.end();
    } catch {}
  });

  return {
    promise,
    cancel: () => {
      if (settled) return;
      settled = true;
      killChild();
      cleanup();
    },
  };
}

export async function pairNode({ hubUrl, code, name, maxConcurrent = 1, mock = false, configPath = CONFIG_PATH }) {
  const cleanHub = String(hubUrl || '').trim().replace(/\/+$/, '');
  if (!cleanHub || !code) throw new Error('必须提供 --hub 地址和 --code 配对码');
  const capabilities = detectCapabilities({ mock });

  const res = await fetch(`${cleanHub}/api/nodes/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: String(code).trim().toUpperCase(),
      name: name || `${os.hostname()}-Bridge`,
      platform: `${process.platform}/${process.arch}`,
      hostname: os.hostname(),
      maxConcurrent: Number(maxConcurrent || 1),
      capabilities,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `配对失败 (HTTP ${res.status})`);

  const cfg = {
    hubUrl: cleanHub,
    nodeId: data.nodeId,
    nodeName: data.nodeName,
    nodeToken: data.nodeToken,
    maxConcurrent: Number(maxConcurrent || 1),
    pairedAt: new Date().toISOString(),
  };
  saveBridgeConfig(cfg, configPath);
  return cfg;
}

export function startBridgeDaemon({ configPath = CONFIG_PATH, mock = false, maxConcurrent, onReady } = {}) {
  const cfg = loadBridgeConfig(configPath);
  if (!cfg || !cfg.hubUrl || !cfg.nodeToken) {
    throw new Error('尚未配对，请先运行 pair 命令或菜单「1 Pair / Login」');
  }

  const concurrency = Number(maxConcurrent || cfg.maxConcurrent || 1);
  const activeJobs = new Map();
  let ws = null;
  let stopped = false;
  let reconnectTimer = null;

  const toWsUrl = (httpUrl) =>
    httpUrl.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://') +
    `/ws/worker?token=${encodeURIComponent(cfg.nodeToken)}`;

  const connect = () => {
    if (stopped) return;
    const url = toWsUrl(cfg.hubUrl);
    ws = new WebSocket(url);

    ws.addEventListener('open', () => {
      const capabilities = detectCapabilities({ mock });
      console.log(`[XingyuBridge] 已上线 -> ${cfg.hubUrl} (节点: ${cfg.nodeName}, 并发上限: ${concurrency})`);
      ws.send(
        JSON.stringify({
          type: 'worker:hello',
          platform: `${process.platform}/${process.arch}`,
          hostname: os.hostname(),
          maxConcurrent: concurrency,
          capabilities,
        })
      );
      onReady?.();
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }

      if (msg.type === 'hub:welcome') {
        console.log(`[XingyuBridge] Hub 确认就绪 | 权限策略: ${msg.accessPolicy} | 暂停状态: ${msg.paused}`);
        return;
      }

      if (msg.type === 'worker:cancel') {
        const running = activeJobs.get(msg.jobId);
        if (running) {
          running.cancel();
          activeJobs.delete(msg.jobId);
          console.log(`[XingyuBridge] 任务 ${msg.jobId} 已被请求取消`);
        }
        return;
      }

      if (msg.type === 'worker:job') {
        if (activeJobs.size >= concurrency) {
          ws.send(JSON.stringify({ type: 'worker:error', jobId: msg.jobId, error: '节点已达并发上限' }));
          return;
        }
        console.log(`[XingyuBridge] 接单 ${msg.jobId} | Bot=${msg.botId} | 房间=${msg.roomName} | 发起人=${msg.requesterName}`);
        const task = runCliTask({
          botId: msg.botId,
          prompt: msg.prompt,
          cliModel: msg.cliModel || '',
          timeoutMs: msg.timeoutMs || 120_000,
          mock,
          onChunk: (delta) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'worker:chunk', jobId: msg.jobId, delta }));
            }
          },
        });
        activeJobs.set(msg.jobId, task);
        task.promise
          .then((res) => {
            activeJobs.delete(msg.jobId);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'worker:done', jobId: msg.jobId, text: res.text, model: res.model }));
            }
            console.log(`[XingyuBridge] 完成 ${msg.jobId}`);
          })
          .catch((err) => {
            activeJobs.delete(msg.jobId);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'worker:error', jobId: msg.jobId, error: err.message }));
            }
            console.error(`[XingyuBridge] 失败 ${msg.jobId}: ${err.message}`);
          });
      }
    });

    ws.addEventListener('close', (ev) => {
      if (stopped) return;
      if (ev.code === 4002 || ev.code === 4000) {
        console.log(`[XingyuBridge] 连接已由服务端终止 (${ev.code}: ${ev.reason || ''})`);
        stopped = true;
        return;
      }
      console.log(`[XingyuBridge] 连接断开 (${ev.code})，3 秒后自动重连...`);
      reconnectTimer = setTimeout(connect, 3000);
    });

    ws.addEventListener('error', () => {
      // handled in close
    });
  };

  connect();

  return {
    stop: () => {
      stopped = true;
      clearTimeout(reconnectTimer);
      for (const task of activeJobs.values()) task.cancel();
      activeJobs.clear();
      try { ws?.close(1000, 'Operator stopped'); } catch {}
    },
  };
}

const isMain =
  process.argv[1] &&
  (process.platform === 'win32'
    ? path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()
    : path.resolve(process.argv[1]) === __filename);
if (isMain) {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === 'check') {
    const integrity = verifyManifest();
    if (!integrity.ok) {
      console.error('完整性校验失败:', integrity.failures.join('; '));
      process.exit(1);
    }
    const caps = detectCapabilities({ mock: Boolean(flags.mock) });
    console.log(`完整性校验 : ${integrity.checked ? 'SHA-256 通过' : '开发模式 (无 manifest)'}`);
    console.log(`运行平台   : ${process.platform}/${process.arch} | Node.js ${process.version}`);
    console.log(`Gemini CLI : ${caps.gemini.available ? `OK (${caps.gemini.version || caps.gemini.path})` : '未检测到 agy'}`);
    console.log(`ChatGPT CLI: ${caps.chatgpt.available ? `OK (${caps.chatgpt.version || caps.chatgpt.path})` : '未检测到 codex'}`);
    process.exit(0);
  }

  if (cmd === 'pair') {
    pairNode({
      hubUrl: flags.hub,
      code: flags.code,
      name: flags.name,
      maxConcurrent: flags['max-concurrent'] || 1,
      mock: Boolean(flags.mock),
    })
      .then((cfg) => {
        console.log(`配对成功！节点名称: ${cfg.nodeName} (${cfg.nodeId})`);
        console.log(`配置已保存至: ${CONFIG_PATH}`);
      })
      .catch((err) => {
        console.error('配对失败:', err.message);
        process.exit(1);
      });
  } else if (cmd === 'start') {
    const integrity = verifyManifest();
    if (!integrity.ok) {
      console.error('完整性校验失败，拒绝启动:', integrity.failures.join('; '));
      process.exit(1);
    }
    try {
      const daemon = startBridgeDaemon({
        mock: Boolean(flags.mock),
        maxConcurrent: flags['max-concurrent'],
      });
      const exitClean = () => {
        console.log('\n[XingyuBridge] 正在安全下线...');
        daemon.stop();
        process.exit(0);
      };
      process.on('SIGINT', exitClean);
      process.on('SIGTERM', exitClean);
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  } else if (cmd === 'status') {
    const cfg = loadBridgeConfig();
    const caps = detectCapabilities();
    console.log('=== XingyuChat Bridge 状态 ===');
    console.log(`配对状态   : ${cfg ? `已配对 -> ${cfg.hubUrl} (${cfg.nodeName})` : '未配对'}`);
    console.log(`Gemini CLI : ${caps.gemini.available ? `已安装 (${caps.gemini.version || 'agy'})` : '未安装'}`);
    console.log(`ChatGPT CLI: ${caps.chatgpt.available ? `已安装 (${caps.chatgpt.version || 'codex'})` : '未安装'}`);
  } else if (cmd === 'logout') {
    if (fs.existsSync(CONFIG_PATH)) {
      fs.unlinkSync(CONFIG_PATH);
      console.log('已清除本地节点配对凭据。');
    } else {
      console.log('当前无本地配对凭据。');
    }
  } else {
    console.log('用法: node bridge.mjs <check|pair|start|status|logout>');
  }
}
