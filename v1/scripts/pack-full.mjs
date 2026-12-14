import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCrossPlatformZip, buildBridgeZip } from './pack-bridge.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const FULL_ZIP_PATH = path.join(DIST_DIR, 'XingyuChat-Full-App.zip');

const INCLUDE_DIRS = ['server', 'public', 'bridge', 'scripts', 'tests'];
const INCLUDE_ROOT_FILES = [
  'package.json',
  'README.md',
  '.gitignore',
  'Setup-Mac.command',
  'Start-Hub.command',
  'start-hub.sh',
  'Start-Hub.cmd',
  'Stop-Hub.cmd',
];

const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.json', '.html', '.css', '.svg', '.md', '.txt', '.sh', '.command', '.cmd', '.gitignore']);
const EXECUTABLE_NAMES = new Set(['Setup-Mac.command', 'Start-Hub.command', 'start-hub.sh', 'Start-Mac.command', 'start.sh', 'bridge.mjs']);

function walkDir(dir, baseRel = '') {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'runs' || entry.name === 'bridge.config.json' || entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    const rel = baseRel ? `${baseRel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...walkDir(full, rel));
    } else if (entry.isFile()) {
      results.push({ full, rel, name: entry.name });
    }
  }
  return results;
}

function normalizeText(buf, ext) {
  const str = buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (ext === '.cmd') return Buffer.from(str.replace(/\n/g, '\r\n'), 'utf8');
  return Buffer.from(str, 'utf8');
}

export function buildFullAppZip() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  // Ensure Bridge ZIP is up to date too
  buildBridgeZip();

  const fileList = [];
  for (const name of INCLUDE_ROOT_FILES) {
    const full = path.join(ROOT, name);
    if (fs.existsSync(full)) {
      fileList.push({ full, rel: name, name });
    }
  }
  for (const dir of INCLUDE_DIRS) {
    const fullDir = path.join(ROOT, dir);
    if (fs.existsSync(fullDir)) {
      fileList.push(...walkDir(fullDir, dir));
    }
  }

  const zipEntries = fileList.map(({ full, rel, name }) => {
    const ext = path.extname(name).toLowerCase() || (name === '.gitignore' ? '.gitignore' : '');
    let data = fs.readFileSync(full);
    if (TEXT_EXTENSIONS.has(ext)) {
      data = normalizeText(data, ext);
    }
    return {
      name: `XingyuChat/${rel}`,
      data,
      executable: EXECUTABLE_NAMES.has(name),
    };
  });

  const zipBuf = createCrossPlatformZip(zipEntries);
  fs.writeFileSync(FULL_ZIP_PATH, zipBuf);
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex').toUpperCase();
  console.log(`Built ${FULL_ZIP_PATH} (${zipBuf.length} bytes, ${zipEntries.length} files)`);
  console.log(`SHA-256: ${sha256}`);
  return { zipPath: FULL_ZIP_PATH, size: zipBuf.length, count: zipEntries.length, sha256 };
}

const isMain =
  process.argv[1] &&
  (process.platform === 'win32'
    ? path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()
    : path.resolve(process.argv[1]) === __filename);
if (isMain) {
  buildFullAppZip();
}
