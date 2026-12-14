// Zero-dependency PNG icon generator for iPhone (apple-touch-icon 180x180) and Mac/Windows PWA (192x192, 512x512).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

// Standard IEEE 802.3 CRC32 table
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

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function blendOver(dst, r, g, b, a) {
  const sa = Math.max(0, Math.min(1, a));
  const da = dst[3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return [0, 0, 0, 0];
  return [
    Math.round((r * sa + dst[0] * da * (1 - sa)) / outA),
    Math.round((g * sa + dst[1] * da * (1 - sa)) / outA),
    Math.round((b * sa + dst[2] * da * (1 - sa)) / outA),
    Math.round(outA * 255),
  ];
}

function sdfRoundedRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdfStar4(x, y, cx, cy, outerR) {
  const dx = Math.abs(x - cx) / outerR;
  const dy = Math.abs(y - cy) / outerR;
  // Astroid-like crisp 4-point sparkle
  const v = Math.pow(dx, 0.58) + Math.pow(dy, 0.58);
  return (v - 1) * outerR * 0.55;
}

function renderIcon(size, { opaque = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 128;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / scale;
      const y = (py + 0.5) / scale;

      // Diagonal indigo (#6366f1) -> blue (#3b82f6) -> emerald (#10b981)
      const t = Math.max(0, Math.min(1, (x + y) / 256));
      let bgR, bgG, bgB;
      if (t < 0.55) {
        const k = t / 0.55;
        bgR = lerp(99, 59, k);
        bgG = lerp(102, 130, k);
        bgB = lerp(241, 246, k);
      } else {
        const k = (t - 0.55) / 0.45;
        bgR = lerp(59, 16, k);
        bgG = lerp(130, 185, k);
        bgB = lerp(246, 129, k);
      }

      // iOS apple-touch-icon requires fully opaque background (iOS adds rounded corners itself)
      let alpha = 1;
      if (!opaque) {
        const dBg = sdfRoundedRect(x, y, 64, 64, 62, 62, 28);
        alpha = Math.max(0, Math.min(1, 0.5 - dBg * scale));
      }

      let col = [Math.round(bgR), Math.round(bgG), Math.round(bgB), Math.round(alpha * 255)];

      // Translucent chat bubble body + tail
      const dBubble = sdfRoundedRect(x, y, 64, 56, 35, 30, 16);
      const inTail = x >= 36 && x <= 56 && y >= 82 && y <= 101 && y - 82 <= (56 - x) * 0.95;
      const bubbleAlpha = inTail
        ? 0.2
        : Math.max(0, Math.min(1, 0.5 - dBubble * scale)) * 0.2;
      if (bubbleAlpha > 0 && alpha > 0) {
        col = blendOver(col, 255, 255, 255, bubbleAlpha * alpha);
      }

      // Left ChatGPT circle emblem (white)
      const dCircle = Math.hypot(x - 49, y - 56) - 10.5;
      const circleAlpha = Math.max(0, Math.min(1, 0.5 - dCircle * scale));
      if (circleAlpha > 0 && alpha > 0) {
        col = blendOver(col, 255, 255, 255, circleAlpha * alpha);
      }

      // Right Gemini 4-point star emblem (white)
      const dStar = sdfStar4(x, y, 79, 56, 13.5);
      const starAlpha = Math.max(0, Math.min(1, 0.5 - dStar * scale));
      if (starAlpha > 0 && alpha > 0) {
        col = blendOver(col, 255, 255, 255, starAlpha * alpha);
      }

      const idx = (py * size + px) * 4;
      rgba[idx] = col[0];
      rgba[idx + 1] = col[1];
      rgba[idx + 2] = col[2];
      rgba[idx + 3] = col[3];
    }
  }
  return encodePng(size, size, rgba);
}

export function generateAllIcons() {
  const outputs = [
    { file: 'apple-touch-icon.png', size: 180, opaque: true },
    { file: 'icon-192.png', size: 192, opaque: false },
    { file: 'icon-512.png', size: 512, opaque: false },
  ];
  for (const spec of outputs) {
    const png = renderIcon(spec.size, { opaque: spec.opaque });
    const outPath = path.join(PUBLIC_DIR, spec.file);
    fs.writeFileSync(outPath, png);
    console.log(`Generated ${spec.file} (${spec.size}x${spec.size}, ${png.length} bytes)`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase();
if (isMain) {
  generateAllIcons();
}
