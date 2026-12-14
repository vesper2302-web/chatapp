import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';

let cachedDetection = null;
let cachedAt = 0;

export function buildCliEnv(baseEnv = process.env) {
  if (process.platform === 'win32') {
    return { ...baseEnv, NO_COLOR: '1' };
  }
  const home = os.homedir();
  const sep = ':';
  const currentParts = String(baseEnv.PATH || '')
    .split(sep)
    .filter(Boolean);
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

  // Include newest nvm node bin on macOS/Linux when launched from Finder (.command)
  const nvmDir = path.join(home, '.nvm', 'versions', 'node');
  try {
    if (fs.existsSync(nvmDir)) {
      const versions = fs
        .readdirSync(nvmDir)
        .filter((d) => d.startsWith('v'))
        .sort()
        .reverse();
      if (versions[0]) {
        extraDirs.unshift(path.join(nvmDir, versions[0], 'bin'));
      }
    }
  } catch {
    // ignore nvm scan errors
  }

  const merged = [...currentParts];
  for (const dir of extraDirs) {
    if (!merged.includes(dir) && fs.existsSync(dir)) {
      merged.push(dir);
    }
  }
  return { ...baseEnv, PATH: merged.join(sep), NO_COLOR: '1' };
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
    const lines = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0) return null;
    if (process.platform === 'win32') {
      const preferred =
        lines.find((p) => p.toLowerCase().endsWith('.exe')) ||
        lines.find((p) => p.toLowerCase().endsWith('.cmd')) ||
        lines[0];
      return preferred;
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

export function detectLocalClis({ force = false } = {}) {
  if (!force && cachedDetection && Date.now() - cachedAt < 30_000) {
    return cachedDetection;
  }
  const agyPath = resolveCommand('agy');
  const codexPath = resolveCommand('codex');
  cachedDetection = {
    gemini: {
      command: 'agy',
      available: Boolean(agyPath),
      path: agyPath || '',
      version: probeVersion(agyPath),
    },
    chatgpt: {
      command: 'codex',
      available: Boolean(codexPath),
      path: codexPath || '',
      version: probeVersion(codexPath),
    },
  };
  cachedAt = Date.now();
  return cachedDetection;
}

export async function runLocalCliBot({
  botId,
  cliCommand = '',
  cliModel = '',
  prompt,
  runsDir,
  timeoutMs = 120_000,
  signal,
  onChunk,
}) {
  const detected = detectLocalClis();
  const cmdName = cliCommand || (botId === 'gemini' ? 'agy' : 'codex');
  const binPath =
    (botId === 'gemini' && cmdName === 'agy' && detected.gemini.path) ||
    (botId === 'chatgpt' && cmdName === 'codex' && detected.chatgpt.path) ||
    resolveCommand(cmdName);

  if (!binPath) {
    throw new Error(`宿主机未检测到 ${cmdName} CLI，请安装并登录后重试，或在设置中配置 API / 连接远程节点`);
  }

  const taskDir = path.join(runsDir, `task-${crypto.randomUUID().slice(0, 12)}`);
  fs.mkdirSync(taskDir, { recursive: true });
  const codexOutFile = path.join(taskDir, 'codex-last.txt');

  const isGeminiCli = botId === 'gemini' || cmdName.toLowerCase().includes('agy');
  let args = [];
  if (isGeminiCli) {
    args = ['--output-format', 'text', '--sandbox', '--disable-slash-commands'];
    if (cliModel) args.push('--model', cliModel);
    args.push('-p', prompt);
  } else {
    args = [
      'exec',
      '--sandbox',
      'read-only',
      '--skip-git-repo-check',
      '--ephemeral',
      '-C',
      taskDir,
      '-o',
      codexOutFile,
    ];
    if (cliModel) args.push('-m', cliModel);
    args.push('-'); // read prompt from stdin
  }

  const isWinScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath);
  const spawnCmd = isWinScript ? 'cmd.exe' : binPath;
  const spawnArgs = isWinScript ? ['/d', '/c', binPath, ...args] : args;

  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    const child = spawn(spawnCmd, spawnArgs, {
      cwd: taskDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: buildCliEnv(),
    });

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try {
        fs.rmSync(taskDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure
      }
    };

    const killChild = () => {
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
        } else if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGTERM');
          } catch {
            child.kill('SIGTERM');
          }
        }
      } catch {
        // ignore
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      killChild();
      cleanup();
      reject(new Error('已停止生成'));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killChild();
      cleanup();
      reject(new Error(`${cmdName} CLI 响应超时 (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    const isCodex = !(botId === 'gemini' || cmdName.toLowerCase().includes('agy'));

    child.stdout.on('data', (chunk) => {
      const str = chunk.toString('utf8');
      stdout += str;
      // For agy plain text mode, stream chunks directly; for codex, stdout includes logs so we prefer -o file
      if (!isCodex && str) {
        onChunk?.(str);
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`启动 ${cmdName} 失败: ${err.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      let finalText = stdout.trim();
      if (isCodex && fs.existsSync(codexOutFile)) {
        const lastMsg = fs.readFileSync(codexOutFile, 'utf8').trim();
        if (lastMsg) {
          finalText = lastMsg;
          onChunk?.(lastMsg);
        }
      }
      cleanup();
      if (code !== 0 && !finalText) {
        reject(new Error(`${cmdName} 退出码 ${code}: ${(stderr || stdout).trim().slice(0, 400)}`));
        return;
      }
      resolve({
        text: finalText || '（模型未返回正文）',
        provider: 'local-cli',
        model: cliModel || cmdName,
      });
    });

    try {
      if (isCodex) {
        child.stdin.write(prompt, 'utf8');
      }
      child.stdin.end();
    } catch {
      // ignore stdin error if process exited early
    }
  });
}
