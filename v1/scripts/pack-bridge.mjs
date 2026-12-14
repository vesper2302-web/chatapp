import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const BRIDGE_DIR = path.join(ROOT, 'bridge');
const DIST_DIR = path.join(ROOT, 'dist');
const STAGE_DIR = path.join(DIST_DIR, 'XingyuChat-Bridge');
const ZIP_PATH = path.join(DIST_DIR, 'XingyuChat-Bridge.zip');

const FILES = [
  { name: 'bridge.mjs', eol: 'lf', executable: true },
  { name: 'Start.cmd', eol: 'crlf', executable: false },
  { name: 'Start-Mac.command', eol: 'lf', executable: true },
  { name: 'start.sh', eol: 'lf', executable: true },
  { name: 'README.txt', eol: 'lf', executable: false },
];

// IEEE 802.3 CRC32 for pure-Node cross-platform ZIP archive creation
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosDate, dosTime };
}

/**
 * Pure-Node RFC 1951 ZIP writer that preserves Unix executable permissions (0755)
 * for macOS/Linux `.command`/`.sh` files even when built on Windows.
 */
export function createCrossPlatformZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { dosDate, dosTime } = dosDateTime();

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : data;
    const crc = crc32(data);

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed: 2.0
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, payload);

    // Central Directory File Header (46 bytes + name)
    // Version made by: 0x031E (3 = Unix, 30 = ZIP 3.0) so macOS unzip / Archive Utility honors Unix modes
    const unixMode = entry.executable ? 0o100755 : 0o100644;
    const extAttrs = (unixMode << 16) >>> 0;

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x031e, 4); // version made by: Unix
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt16LE(0, 34); // disk start
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(extAttrs, 38); // external attrs (Unix mode)
    cdh.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function normalizeEol(content, eol) {
  const lf = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return eol === 'crlf' ? lf.replace(/\n/g, '\r\n') : lf;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
}

export function buildBridgeZip() {
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  const manifestLines = ['# XingyuChat Bridge SHA-256 Integrity Manifest'];
  const zipEntries = [];

  for (const spec of FILES) {
    const src = path.join(BRIDGE_DIR, spec.name);
    const dst = path.join(STAGE_DIR, spec.name);
    const raw = fs.readFileSync(src, 'utf8');
    const normalized = normalizeEol(raw, spec.eol);
    const buf = Buffer.from(normalized, 'utf8');
    fs.writeFileSync(dst, buf);
    if (process.platform !== 'win32' && spec.executable) {
      fs.chmodSync(dst, 0o755);
    }
    manifestLines.push(`${sha256Buffer(buf)}  ${spec.name}`);
    zipEntries.push({ name: spec.name, data: buf, executable: spec.executable });
  }

  const manifestBuf = Buffer.from(manifestLines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(STAGE_DIR, 'manifest.sha256'), manifestBuf);
  zipEntries.push({ name: 'manifest.sha256', data: manifestBuf, executable: false });

  const zipBuffer = createCrossPlatformZip(zipEntries);
  fs.writeFileSync(ZIP_PATH, zipBuffer);

  const zipHash = sha256Buffer(zipBuffer);
  const size = zipBuffer.length;
  console.log(`Built ${ZIP_PATH} (${size} bytes)`);
  console.log(`SHA-256: ${zipHash}`);
  return { zipPath: ZIP_PATH, stageDir: STAGE_DIR, sha256: zipHash, size };
}

const isMain =
  process.argv[1] &&
  (process.platform === 'win32'
    ? path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()
    : path.resolve(process.argv[1]) === __filename);
if (isMain) {
  buildBridgeZip();
}
