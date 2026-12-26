/**
 * Generador minimalista de códigos QR ISO/IEC 18004 (Modo Byte, corrección de error M, versiones 1–6).
 * Cero dependencias externas, 100 % determinista y escaneable por cámaras iOS/Android.
 */

interface VersionSpec {
  readonly version: number;
  readonly size: number;
  readonly dataCodewords: number;
  readonly ecPerBlock: number;
  readonly blocks: number;
  readonly align: readonly number[];
}

// Tabla oficial ISO/IEC 18004 para nivel de corrección M (15 % de recuperación).
const VERSIONS_M: readonly VersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, ecPerBlock: 10, blocks: 1, align: [] },
  { version: 2, size: 25, dataCodewords: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] },
];

// Tablas GF(256) con polinomio primitivo 0x11d (x^8 + x^4 + x^3 + x^2 + 1).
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
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j]! ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  // Indicador de modo Byte (0100) + longitud (8 bits en versiones 1–9).
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const capacityBits = spec.dataCodewords * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminator);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]!;
    out[i] = byte;
  }
  const padBytes = [0xec, 0x11];
  let p = 0;
  for (let i = bits.length / 8; i < spec.dataCodewords; i++) {
    out[i] = padBytes[p++ & 1]!;
  }
  return out;
}

function interleaveCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const blockLen = spec.dataCodewords / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.subarray(b * blockLen, (b + 1) * blockLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }
  const total = spec.dataCodewords + spec.blocks * spec.ecPerBlock;
  const result = new Uint8Array(total);
  let idx = 0;
  for (let i = 0; i < blockLen; i++) {
    for (let b = 0; b < spec.blocks; b++) result[idx++] = dataBlocks[b]![i]!;
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) result[idx++] = ecBlocks[b]![i]!;
  }
  return result;
}

function formatInfoBits(mask: number): number {
  // ECC M = 00 (2 bits) + mask (3 bits).
  const data = (0b00 << 3) | (mask & 0b111);
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0b10100110111 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function scoreMatrix(grid: Uint8Array, size: number): number {
  let penalty = 0;
  const at = (r: number, c: number) => grid[r * size + c]!;
  // Regla 1: corridas horizontales y verticales >= 5.
  for (let r = 0; r < size; r++) {
    let runH = 1, runV = 1;
    for (let c = 1; c < size; c++) {
      if (at(r, c) === at(r, c - 1)) runH++;
      else { if (runH >= 5) penalty += runH - 2; runH = 1; }
      if (at(c, r) === at(c - 1, r)) runV++;
      else { if (runV >= 5) penalty += runV - 2; runV = 1; }
    }
    if (runH >= 5) penalty += runH - 2;
    if (runV >= 5) penalty += runV - 2;
  }
  // Regla 2: bloques 2x2 uniformes.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = at(r, c);
      if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) penalty += 3;
    }
  }
  // Regla 4: balance de módulos oscuros respecto de 50 %.
  let dark = 0;
  for (let i = 0; i < grid.length; i++) dark += grid[i]!;
  const pct = (dark * 100) / grid.length;
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return penalty;
}

export function generateQrMatrix(text: string): { size: number; modules: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSIONS_M.find((v) => bytes.length <= v.dataCodewords - 2);
  if (!spec) {
    throw new RangeError("El enlace excede el límite soportado para el QR local (106 bytes).");
  }

  const size = spec.size;
  const fixed = new Uint8Array(size * size);
  const base = new Uint8Array(size * size);
  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    fixed[r * size + c] = 1;
    base[r * size + c] = dark ? 1 : 0;
  };

  // Patrones de búsqueda (7x7) + separadores blancos.
  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dark =
          dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFixed(top + dr, left + dc, dark);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Patrones de alineación (5x5).
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (fixed[r * size + c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFixed(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Patrones de sincronización (timing).
  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  // Módulo oscuro fijo + reserva de bits de formato.
  for (let i = 0; i < 9; i++) {
    if (!fixed[8 * size + i]) setFixed(8, i, false);
    if (!fixed[i * size + 8]) setFixed(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFixed(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i++) {
    setFixed(size - 1 - i, 8, false);
  }
  setFixed(size - 8, 8, true);

  const codewords = interleaveCodewords(encodeDataCodewords(bytes, spec), spec);
  const dataBits: number[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) dataBits.push((cw >>> b) & 1);
  }

  // Colocación en zigzag de derecha a izquierda.
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (const dc of [0, -1]) {
        const c = right + dc;
        if (fixed[r * size + c]) continue;
        base[r * size + c] = bitIdx < dataBits.length ? dataBits[bitIdx++]! : 0;
      }
    }
    upward = !upward;
  }

  const writeFormat = (grid: Uint8Array, mask: number) => {
    const bits = formatInfoBits(mask);
    const bit = (i: number) => (bits >>> i) & 1;
    for (let i = 0; i <= 5; i++) grid[8 * size + i] = bit(14 - i);
    grid[8 * size + 7] = bit(8);
    grid[8 * size + 8] = bit(7);
    grid[7 * size + 8] = bit(6);
    for (let i = 0; i <= 5; i++) grid[(5 - i) * size + 8] = bit(5 - i);
    for (let i = 0; i < 7; i++) grid[(size - 1 - i) * size + 8] = bit(14 - i);
    for (let i = 0; i < 8; i++) grid[8 * size + (size - 8 + i)] = bit(7 - i);
  };

  let bestGrid = base;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Uint8Array(base);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!fixed[r * size + c] && maskBit(mask, r, c)) {
          candidate[r * size + c]! ^= 1;
        }
      }
    }
    writeFormat(candidate, mask);
    const score = scoreMatrix(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return { size, modules: bestGrid };
}

export function buildQrSvg(text: string, label = "Código QR del establecimiento"): string {
  const { size, modules } = generateQrMatrix(text);
  const quiet = 4;
  const total = size + quiet * 2;
  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r * size + c]) { c++; continue; }
      const start = c;
      while (c < size && modules[r * size + c]) c++;
      parts.push(`M${start + quiet},${r + quiet}h${c - start}v1h-${c - start}z`);
    }
  }
  const safeLabel = label
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${safeLabel}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#FFFFFF"/><path fill="#08152D" d="${parts.join("")}"/></svg>`;
}
