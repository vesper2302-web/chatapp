// Pure-JS ISO/IEC 18004 QR Code Generator (Byte Mode, Error Correction Level L, Versions 1..10)
// Zero external dependencies. Verified GF(256) Reed-Solomon, alignment patterns, format & version BCH.

const EC_L_SPECS = [
  null,
  { size: 21, total: 26,  ecPerBlock: 7,  blocks: [[1, 19]], align: [] },
  { size: 25, total: 44,  ecPerBlock: 10, blocks: [[1, 34]], align: [6, 18] },
  { size: 29, total: 70,  ecPerBlock: 15, blocks: [[1, 55]], align: [6, 22] },
  { size: 33, total: 100, ecPerBlock: 20, blocks: [[1, 80]], align: [6, 26] },
  { size: 37, total: 134, ecPerBlock: 26, blocks: [[1, 108]], align: [6, 30] },
  { size: 41, total: 172, ecPerBlock: 18, blocks: [[2, 68]], align: [6, 34] },
  { size: 45, total: 196, ecPerBlock: 20, blocks: [[2, 78]], align: [6, 22, 38] },
  { size: 49, total: 242, ecPerBlock: 24, blocks: [[2, 97]], align: [6, 24, 42] },
  { size: 53, total: 292, ecPerBlock: 30, blocks: [[2, 116]], align: [6, 26, 46] },
  { size: 57, total: 346, ecPerBlock: 18, blocks: [[2, 68], [2, 69]], align: [6, 28, 50] },
];

// GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(dataBytes, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const b of dataBytes) {
    const factor = b ^ rem[0];
    for (let i = 0; i < ecLen - 1; i++) rem[i] = rem[i + 1];
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecLen; i++) {
        rem[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return rem;
}

function bchFormatBits(mask) {
  // EC Level L = 01 (2 bits) + mask (3 bits) = 5-bit data
  const data = (0b01 << 3) | (mask & 0x7);
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionBits(version) {
  let rem = version << 12;
  for (let i = 5; i >= 0; i--) {
    if (rem & (1 << (i + 12))) rem ^= 0x1f25 << i;
  }
  return (version << 12) | rem;
}

function chooseVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const spec = EC_L_SPECS[v];
    const dataCap = spec.blocks.reduce((sum, [cnt, dc]) => sum + cnt * dc, 0);
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    if (headerBits + byteLen * 8 <= dataCap * 8) {
      return { version: v, spec, dataCap };
    }
  }
  throw new Error('QR payload exceeds supported Version 10 capacity (271 bytes)');
}

function buildCodewords(bytes, version, spec, dataCap) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = dataCap * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }
  const pads = [0xec, 0x11];
  let pi = 0;
  while (data.length < dataCap) {
    data.push(pads[pi & 1]);
    pi++;
  }

  // Split into blocks and interleave
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, dc] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = data.slice(offset, offset + dc);
      offset += dc;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
    }
  }

  const out = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return out;
}

function drawFinder(grid, isFunc, r0, c0) {
  const n = grid.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= n || c < 0 || c >= n) continue;
      const dark =
        (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) ||
        (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) ||
        (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
      grid[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    }
  }
}

function drawAlignment(grid, isFunc, cr, cc) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      grid[cr + dr][cc + dc] = dark ? 1 : 0;
      isFunc[cr + dr][cc + dc] = 1;
    }
  }
}

function placeFormat(grid, isFunc, mask) {
  const n = grid.length;
  const bits = bchFormatBits(mask);
  const bit = (i) => (bits >> i) & 1;

  for (let i = 0; i <= 5; i++) { grid[8][i] = bit(14 - i); isFunc[8][i] = 1; }
  grid[8][7] = bit(8); isFunc[8][7] = 1;
  grid[8][8] = bit(7); isFunc[8][8] = 1;
  grid[7][8] = bit(6); isFunc[7][8] = 1;
  for (let i = 0; i <= 5; i++) { grid[5 - i][8] = bit(5 - i); isFunc[5 - i][8] = 1; }

  for (let i = 0; i <= 7; i++) { grid[8][n - 1 - i] = bit(i); isFunc[8][n - 1 - i] = 1; }
  for (let i = 0; i <= 6; i++) { grid[n - 7 + i][8] = bit(14 - i); isFunc[n - 7 + i][8] = 1; }
  grid[n - 8][8] = 1; isFunc[n - 8][8] = 1; // dark module
}

function placeVersion(grid, isFunc, version) {
  if (version < 7) return;
  const n = grid.length;
  const bits = bchVersionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = (bits >> i) & 1;
    const a = Math.floor(i / 3);
    const b = n - 11 + (i % 3);
    grid[a][b] = dark; isFunc[a][b] = 1;
    grid[b][a] = dark; isFunc[b][a] = 1;
  }
}

function maskCond(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function computePenalty(grid) {
  const n = grid.length;
  let score = 0;
  // Rule 1: adjacent runs >= 5
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (grid[r][c] === grid[r - 1][c]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 4: balance
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += grid[r][c];
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export function generateQrMatrix(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  const { version, spec, dataCap } = chooseVersion(bytes.length);
  const n = spec.size;
  const codewords = buildCodewords(bytes, version, spec, dataCap);

  const baseGrid = Array.from({ length: n }, () => new Uint8Array(n));
  const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

  drawFinder(baseGrid, isFunc, 0, 0);
  drawFinder(baseGrid, isFunc, 0, n - 7);
  drawFinder(baseGrid, isFunc, n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    const dark = (i & 1) === 0 ? 1 : 0;
    baseGrid[6][i] = dark; isFunc[6][i] = 1;
    baseGrid[i][6] = dark; isFunc[i][6] = 1;
  }

  // Alignment patterns
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (isFunc[r][c]) continue;
      drawAlignment(baseGrid, isFunc, r, c);
    }
  }

  // Reserve format & version areas
  placeFormat(baseGrid, isFunc, 0);
  placeVersion(baseGrid, isFunc, version);

  // Place data bits
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let dark = 0;
        if (bitIdx < totalBits) {
          dark = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        baseGrid[r][c] = dark;
      }
    }
    upward = !upward;
  }

  // Evaluate 8 masks
  let bestGrid = null;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseGrid.map((row) => new Uint8Array(row));
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!isFunc[r][c] && maskCond(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    placeFormat(candidate, isFunc, mask);
    const penalty = computePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestGrid = candidate;
    }
  }

  return { version, size: n, modules: bestGrid };
}

export function generateQrSvg(text, { margin = 4, dark = '#0f172a', light = '#ffffff' } = {}) {
  const { size, modules } = generateQrMatrix(text);
  const full = size + margin * 2;
  let pathData = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) {
        pathData += `M${c + margin},${r + margin}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${full}" height="${full}" fill="${light}"/><path d="${pathData}" fill="${dark}"/></svg>`;
}
