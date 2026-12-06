// Zero-egress, zero-dependency ISO/IEC 18004 QR Code (Model 2, ECC Level L, Byte Mode) SVG generator.
// Preserves 100% "Runs on Atlassian" compliance — no external QR APIs or network calls.

const VERSION_SPECS_L = [
  null,
  { total: 26, ecPerBlock: 7, blocks: [[1, 19]], align: [] }, // v1 (17 bytes)
  { total: 44, ecPerBlock: 10, blocks: [[1, 34]], align: [6, 18] }, // v2 (32 bytes)
  { total: 70, ecPerBlock: 15, blocks: [[1, 55]], align: [6, 22] }, // v3 (53 bytes)
  { total: 100, ecPerBlock: 20, blocks: [[1, 80]], align: [6, 26] }, // v4 (78 bytes)
  { total: 134, ecPerBlock: 26, blocks: [[1, 108]], align: [6, 30] }, // v5 (106 bytes)
  { total: 172, ecPerBlock: 18, blocks: [[2, 68]], align: [6, 34] }, // v6 (134 bytes)
  { total: 196, ecPerBlock: 20, blocks: [[2, 78]], align: [6, 22, 38] }, // v7 (154 bytes)
  { total: 242, ecPerBlock: 24, blocks: [[2, 97]], align: [6, 24, 42] }, // v8 (192 bytes)
  { total: 292, ecPerBlock: 30, blocks: [[2, 116]], align: [6, 26, 46] }, // v9 (230 bytes)
  { total: 346, ecPerBlock: 18, blocks: [[2, 68], [2, 69]], align: [6, 28, 50] }, // v10 (271 bytes)
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data, ecCount) {
  const gen = buildRsGenerator(ecCount);
  const reg = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ reg[0];
    for (let j = 0; j < ecCount - 1; j += 1) {
      reg[j] = reg[j + 1] ^ gfMul(gen[j + 1], factor);
    }
    reg[ecCount - 1] = gfMul(gen[ecCount], factor);
  }
  return reg;
}

function utf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') {
    return Array.from(new TextEncoder().encode(String(str || '')));
  }
  const out = [];
  const s = unescape(encodeURIComponent(String(str || '')));
  for (let i = 0; i < s.length; i += 1) out.push(s.charCodeAt(i));
  return out;
}

function computeFormatBitsL(mask) {
  const data5 = (0b01 << 3) | (mask & 0x7);
  let rem = data5 << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data5 << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function maskTest(mask, r, c) {
  if (mask === 0) return (r + c) % 2 === 0;
  if (mask === 1) return r % 2 === 0;
  if (mask === 2) return c % 3 === 0;
  if (mask === 3) return (r + c) % 3 === 0;
  return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
}

/** Encodes a string (up to ~270 UTF-8 bytes) into a boolean 2D QR module matrix. */
export function encodeQrMatrix(text) {
  const bytes = utf8Bytes(text).slice(0, 270);
  let version = 1;
  for (let v = 1; v <= 10; v += 1) {
    const spec = VERSION_SPECS_L[v];
    const dataCw = spec.blocks.reduce((sum, [cnt, len]) => sum + cnt * len, 0);
    const countBits = v <= 9 ? 8 : 16;
    if (4 + countBits + bytes.length * 8 <= dataCw * 8) {
      version = v;
      break;
    }
    if (v === 10) version = 10;
  }

  const spec = VERSION_SPECS_L[version];
  const totalDataCw = spec.blocks.reduce((sum, [cnt, len]) => sum + cnt * len, 0);
  const countBits = version <= 9 ? 8 : 16;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, countBits);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalDataCw * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) b = (b << 1) | bits[i + j];
    dataBytes.push(b);
  }
  let padIdx = 0;
  while (dataBytes.length < totalDataCw) {
    dataBytes.push(padIdx % 2 === 0 ? 0xec : 0x11);
    padIdx += 1;
  }

  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [blockCount, blockDataLen] of spec.blocks) {
    for (let b = 0; b < blockCount; b += 1) {
      const slice = dataBytes.slice(offset, offset + blockDataLen);
      offset += blockDataLen;
      dataBlocks.push(slice);
      ecBlocks.push(Array.from(computeRsRemainder(slice, spec.ecPerBlock)));
    }
  }

  const finalCodewords = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalCodewords.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const blk of ecBlocks) {
      finalCodewords.push(blk[i]);
    }
  }

  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunctionModule = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  const drawFinder = (topR, leftC) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunctionModule(topR + dr, leftC + dc, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    setFunctionModule(6, i, i % 2 === 0);
    setFunctionModule(i, 6, i % 2 === 0);
  }

  const align = spec.align;
  for (let i = 0; i < align.length; i += 1) {
    for (let j = 0; j < align.length; j += 1) {
      const cr = align[i];
      const cc = align[j];
      const overlapsFinder =
        (i === 0 && j === 0) ||
        (i === 0 && j === align.length - 1) ||
        (i === align.length - 1 && j === 0);
      if (!overlapsFinder) {
        for (let dr = -2; dr <= 2; dr += 1) {
          for (let dc = -2; dc <= 2; dc += 1) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunctionModule(cr + dr, cc + dc, dist !== 1);
          }
        }
      }
    }
  }

  // Dark module + reserve format areas
  setFunctionModule(size - 8, 8, true);
  for (let i = 0; i <= 8; i += 1) {
    if (!isFunc[i][8]) setFunctionModule(i, 8, false);
    if (!isFunc[8][i]) setFunctionModule(8, i, false);
  }
  for (let i = 0; i < 8; i += 1) {
    if (!isFunc[8][size - 1 - i]) setFunctionModule(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    if (!isFunc[size - 1 - i][8]) setFunctionModule(size - 1 - i, 8, false);
  }

  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      setFunctionModule(a, b, bit);
      setFunctionModule(b, a, bit);
    }
  }

  // Zigzag data placement
  let bitIdx = 0;
  const totalCwBits = finalCodewords.length * 8;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = rightCol - dc;
        if (!isFunc[r][c]) {
          let dark = false;
          if (bitIdx < totalCwBits) {
            const cw = finalCodewords[bitIdx >> 3];
            dark = ((cw >> (7 - (bitIdx & 7))) & 1) === 1;
            bitIdx += 1;
          }
          modules[r][c] = dark ? 1 : 0;
        }
      }
    }
    upward = !upward;
  }

  // Apply mask 0 & write format bits
  const mask = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (!isFunc[r][c] && maskTest(mask, r, c)) {
        modules[r][c] ^= 1;
      }
    }
  }

  const fmt = computeFormatBitsL(mask);
  for (let i = 0; i <= 5; i += 1) modules[i][8] = (fmt >> i) & 1;
  modules[7][8] = (fmt >> 6) & 1;
  modules[8][8] = (fmt >> 7) & 1;
  modules[8][7] = (fmt >> 8) & 1;
  for (let i = 9; i <= 14; i += 1) modules[8][14 - i] = (fmt >> i) & 1;
  for (let i = 0; i <= 7; i += 1) modules[8][size - 1 - i] = (fmt >> i) & 1;
  for (let i = 8; i <= 14; i += 1) modules[size - 15 + i][8] = (fmt >> i) & 1;

  return modules;
}

/** Builds a compact SVG `<path d="...">` + viewBox for embedding in React or standalone printable HTML. */
export function buildQrSvgData(text, margin = 2) {
  const mat = encodeQrMatrix(text);
  const n = mat.length;
  const dim = n + margin * 2;
  const parts = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (mat[r][c]) {
        parts.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }
  return { dim, pathD: parts.join('') };
}
