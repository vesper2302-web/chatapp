import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');

export function loadConfig(overrides = {}) {
  const dataDir = path.resolve(
    overrides.dataDir || process.env.XINGYU_DATA_DIR || path.join(ROOT_DIR, 'data')
  );
  const runsDir = path.resolve(
    overrides.runsDir || process.env.XINGYU_RUNS_DIR || path.join(ROOT_DIR, 'runs')
  );
  const port = Number(overrides.port ?? process.env.PORT ?? process.env.XINGYU_PORT ?? 3456);
  const host = overrides.host || process.env.XINGYU_HOST || '0.0.0.0';
  const publicUrl = (overrides.publicUrl || process.env.XINGYU_PUBLIC_URL || '').replace(/\/+$/, '');
  const tlsCert = overrides.tlsCert || process.env.XINGYU_TLS_CERT || '';
  const tlsKey = overrides.tlsKey || process.env.XINGYU_TLS_KEY || '';

  return {
    rootDir: ROOT_DIR,
    publicDir: path.join(ROOT_DIR, 'public'),
    dataDir,
    runsDir,
    dbPath: overrides.dbPath || path.join(dataDir, 'xingyuchat.sqlite'),
    port,
    host,
    publicUrl,
    tlsCert,
    tlsKey,
    enableLocalCli:
      overrides.enableLocalCli ??
      (process.env.XINGYU_ENABLE_LOCAL_CLI !== 'false'),
    botTimeoutMs: Number(overrides.botTimeoutMs ?? process.env.XINGYU_BOT_TIMEOUT_MS ?? 120_000),
    maxHistoryMessages: Number(overrides.maxHistoryMessages ?? process.env.XINGYU_MAX_HISTORY ?? 24),
    maxWsPayloadBytes: 2 * 1024 * 1024,
  };
}
