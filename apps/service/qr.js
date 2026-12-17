// Zero-dependency ISO/IEC 18004 QR Code encoder (Versions 1–10, Byte mode, ECC Level M).
// Used locally to generate phone-pairing QR codes without sending sensitive one-time ticket URLs to any external service.

const ALIGNMENT = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50]
];

// [dataCodewords, ecPerBlock, [[blockCount, dataPerBlock], ...]] for ECC Level M, Versions 1–10.
const VERSION_M = [
  null,
  [16, 10, [[1, 16]]],
  [28, 16, [[1, 28]]],
  [44, 26, [[1, 44]]],
  [64, 18, [[2, 32]]],
  [86, 24, [[2, 43]]],
  [108, 16, [[4, 27]]],
  [124, 18, [[4, 31]]],
  [154, 22, [[2, 38], [2, 39]]],
  [182, 22, [[3, 36], [2, 37]]],
  [216, 26, [[4, 43], [1, 44]]]
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

function rsGenerator(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function pickVersion(byteLength) {
  for (let v = 1; v < VERSION_M.length; v++) {
    const countBits = v <= 9 ? 8 : 16;
    const capacityBits = VERSION_M[v][0] * 8;
    if (4 + countBits + byteLength * 8 <= capacityBits) return v;
  }
  throw Error(`QR 内容过长（${byteLength} 字节，上限 213 字节）`);
}

function encodeCodewords(bytes, version) {
  const [dataTotal, ecPerBlock, groups] = VERSION_M[version];
  const bits = [];
  const push = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  push(0b0100, 4); // Byte mode
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const maxBits = dataTotal * 8;
  push(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data = new Uint8Array(dataTotal);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    data[idx++] = byte;
  }
  const pad = [0xec, 0x11];
  for (let p = 0; idx < dataTotal; p++) data[idx++] = pad[p & 1];

  const blocks = [];
  let offset = 0;
  for (const [count, len] of groups) {
    for (let i = 0; i < count; i++) {
      const slice = data.subarray(offset, offset + len);
      offset += len;
      blocks.push({ data: slice, ec: rsRemainder(slice, ecPerBlock) });
    }
  }

  const maxDataLen = Math.max(...blocks.map(b => b.data.length));
  const out = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const b of blocks) out.push(b.ec[i]);
  }
  return out;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0,
  (r, c) => ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0
];

function bch(data, gen, dataBits, totalBits) {
  const shift = totalBits - dataBits;
  let rem = data << shift;
  for (let i = dataBits - 1; i >= 0; i--) {
    if ((rem >>> (i + shift)) & 1) rem ^= gen << i;
  }
  return (data << shift) | rem;
}

function formatBits(mask) {
  // ECC Level M = 0b00
  return bch(mask & 7, 0x537, 5, 15) ^ 0x5412;
}

function versionBits(version) {
  return bch(version, 0x1f25, 6, 18);
}

function buildBaseMatrix(version) {
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Uint8Array(size));
  const fixed = Array.from({ length: size }, () => new Uint8Array(size));
  const set = (r, c, v) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r][c] = v ? 1 : 0;
      fixed[r][c] = 1;
    }
  };

  // Finder patterns + separators
  const finder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        set(top + r, left + c, dark);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  // Alignment patterns
  const centers = ALIGNMENT[version];
  for (const r of centers) {
    for (const c of centers) {
      if (fixed[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          set(r + dr, c + dc, dist !== 1);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!fixed[6][i]) set(6, i, (i & 1) === 0);
    if (!fixed[i][6]) set(i, 6, (i & 1) === 0);
  }

  // Reserve format info & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      fixed[8][i] = 1;
      fixed[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) fixed[8][size - 1 - i] = 1;
  for (let i = 0; i < 7; i++) fixed[size - 1 - i][8] = 1;
  set(size - 8, 8, 1);

  // Version info (V7+)
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        const bit = (bits >>> (i * 3 + j)) & 1;
        set(size - 11 + j, i, bit);
        set(i, size - 11 + j, bit);
      }
    }
  }
  return { size, grid, fixed };
}

function writeFormat(grid, mask) {
  const size = grid.length;
  const bits = formatBits(mask);
  const bit = i => (bits >>> i) & 1;
  // Top-left (bits 14..0)
  for (let i = 0; i <= 5; i++) grid[8][i] = bit(14 - i);
  grid[8][7] = bit(8);
  grid[8][8] = bit(7);
  grid[7][8] = bit(6);
  for (let i = 0; i <= 5; i++) grid[5 - i][8] = bit(5 - i);
  // Bottom-left (bits 14..8) and top-right (bits 7..0)
  for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = bit(14 - i);
  for (let i = 0; i < 8; i++) grid[8][size - 8 + i] = bit(7 - i);
}

function penalty(grid) {
  const n = grid.length;
  let score = 0;
  // Rule 1: runs of 5+ same color in rows and columns
  for (let r = 0; r < n; r++) {
    let runR = 1;
    let runC = 1;
    for (let i = 1; i < n; i++) {
      if (grid[r][i] === grid[r][i - 1]) {
        runR++;
        if (runR === 5) score += 3;
        else if (runR > 5) score += 1;
      } else runR = 1;
      if (grid[i][r] === grid[i - 1][r]) {
        runC++;
        if (runC === 5) score += 3;
        else if (runC > 5) score += 1;
      } else runC = 1;
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 3: finder-like 1:1:3:1:1 with 4 light modules on either side
  const match = (get, len) => {
    for (let i = 0; i <= len - 11; i++) {
      const a = get(i), b = get(i + 1), c = get(i + 2), d = get(i + 3), e = get(i + 4),
        f = get(i + 5), g = get(i + 6), h = get(i + 7), k = get(i + 8), l = get(i + 9), m = get(i + 10);
      if ((a && !b && c && d && e && !f && g && !h && !k && !l && !m) ||
          (!a && !b && !c && !d && e && !f && g && h && k && !l && m)) score += 40;
    }
  };
  for (let i = 0; i < n; i++) {
    match(j => grid[i][j], n);
    match(j => grid[j][i], n);
  }
  // Rule 4: dark ratio deviation from 50%
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += grid[r][c];
  score += Math.floor(Math.abs(dark * 100 / (n * n) - 50) / 5) * 10;
  return score;
}

/** Encode UTF-8 text into a scannable QR matrix ({ version, size, rows: string[] }). */
export function encodeQr(text) {
  if (typeof text !== 'string' || !text.length) throw Error('QR 内容不能为空');
  const bytes = Buffer.from(text, 'utf8');
  const version = pickVersion(bytes.length);
  const codewords = encodeCodewords(bytes, version);
  const { size, grid: base, fixed } = buildBaseMatrix(version);

  // Place data bits in upward/downward 2-column zig-zag right-to-left (skipping col 6)
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (fixed[r][c]) continue;
        const bit = bitIndex < totalBits
          ? (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1
          : 0;
        base[r][c] = bit;
        bitIndex++;
      }
    }
    upward = !upward;
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid = null;
  for (let mask = 0; mask < 8; mask++) {
    const fn = MASKS[mask];
    const candidate = base.map((row, r) => {
      const copy = Uint8Array.from(row);
      for (let c = 0; c < size; c++) {
        if (!fixed[r][c] && fn(r, c)) copy[c] ^= 1;
      }
      return copy;
    });
    writeFormat(candidate, mask);
    const sc = penalty(candidate);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  return {
    version,
    mask: bestMask,
    size,
    rows: bestGrid.map(row => Array.from(row, v => (v ? '1' : '0')).join(''))
  };
}
