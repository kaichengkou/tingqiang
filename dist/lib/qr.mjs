// QR codes for 「推荐听腔」 and the download page, made here so nothing is fetched: byte mode, versions 1 to 10,
// error correction L or M, following ISO/IEC 18004 (the layout and Reed–Solomon arithmetic follow Project Nayuki's
// well-known description of the standard). A link of up to 213 bytes fits.

// [error-correction codewords per block, [blocks, data codewords per block], ...] for versions 1–10.
const BLOCKS = {
  L: [[7, [1, 19]], [10, [1, 34]], [15, [1, 55]], [20, [1, 80]], [26, [1, 108]], [18, [2, 68]], [20, [2, 78]], [24, [2, 97]], [30, [2, 116]], [18, [2, 68], [2, 69]]],
  M: [[10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]], [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]]],
};
const ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const FORMAT_BITS = {L: 1, M: 0};

function multiply(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; }
  return z;
}
function divisor(degree) {
  const result = new Array(degree).fill(0); result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) { result[j] = multiply(result[j], root); if (j + 1 < degree) result[j] ^= result[j + 1]; }
    root = multiply(root, 2);
  }
  return result;
}
function remainder(data, by) {
  const result = new Array(by.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift(); result.push(0);
    by.forEach((coefficient, i) => { result[i] ^= multiply(coefficient, factor); });
  }
  return result;
}

/** The codewords for text at this version and level: data blocks with their error correction, interleaved. Null if it does not fit. */
export function codewords(text, version, level = 'M') {
  const [ecLength, ...groups] = BLOCKS[level][version - 1];
  const blocks = groups.flatMap(([count, length]) => Array(count).fill(length)), capacity = blocks.reduce((a, b) => a + b, 0);
  const bytes = new TextEncoder().encode(text), countBits = version < 10 ? 8 : 16, bits = [];
  const push = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(4, 4); push(bytes.length, countBits); for (const byte of bytes) push(byte, 8);
  if (bits.length > capacity * 8) return null;
  push(0, Math.min(4, capacity * 8 - bits.length));
  push(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xec; bits.length < capacity * 8; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data = Array.from({length: capacity}, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => a << 1 | b, 0));
  const by = divisor(ecLength), split = [];
  let at = 0;
  for (const length of blocks) { const block = data.slice(at, at + length); at += length; split.push({data: block, ec: remainder(block, by)}); }
  const out = [], longest = Math.max(...blocks);
  for (let i = 0; i < longest; i++) for (const block of split) if (i < block.data.length) out.push(block.data[i]);
  for (let i = 0; i < ecLength; i++) for (const block of split) out.push(block.ec[i]);
  return out;
}

/** A QR code for text: {size, modules} where modules[y][x] is true for dark. */
export function qrCode(text, {level = 'M'} = {}) {
  let version = 1, words = null;
  for (; version <= 10 && !(words = codewords(text, version, level)); version++);
  if (!words) throw new Error('链接太长，放不进二维码。');
  const size = version * 4 + 17, modules = Array.from({length: size}, () => new Array(size).fill(false)), fixed = Array.from({length: size}, () => new Array(size).fill(false));
  const set = (x, y, dark) => { modules[y][x] = dark; fixed[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, distance = Math.max(Math.abs(dx), Math.abs(dy));
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, distance !== 2 && distance !== 4);
    }
  }
  const centres = ALIGNMENT[version - 1], last = centres.length - 1;
  centres.forEach((cx, i) => centres.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const drawFormat = mask => {
    const data = FORMAT_BITS[level] << 3 | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = (data << 10 | rem) ^ 0x5412, bit = i => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  drawFormat(0);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = version << 12 | rem;
    for (let i = 0; i < 18; i++) { const dark = ((bits >>> i) & 1) === 1, a = size - 11 + i % 3, b = Math.floor(i / 3); set(a, b, dark); set(b, a, dark); }
  }
  // The data, two columns at a time in a zigzag from the bottom right, skipping the timing column.
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - vertical : vertical;
      if (fixed[y][x]) continue;
      modules[y][x] = index < words.length * 8 && ((words[index >>> 3] >>> (7 - (index & 7))) & 1) === 1;
      index++;
    }
  }
  const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
    (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
  const apply = mask => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && MASKS[mask](x, y)) modules[y][x] = !modules[y][x]; };
  let best = 0, lowest = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    apply(mask); drawFormat(mask);
    const score = penalty(modules, size);
    if (score < lowest) { lowest = score; best = mask; }
    apply(mask);
  }
  apply(best); drawFormat(best);
  return {size, modules, version, mask: best};
}

/** The standard's penalty for a mask: runs, 2×2 blocks, finder-like patterns, and dark/light balance. */
function penalty(modules, size) {
  let score = 0, dark = 0;
  const lines = [...modules, ...Array.from({length: size}, (_, x) => modules.map(row => row[x]))];
  for (const line of lines) {
    for (let i = 0, run = 1; i < size; i++) {
      if (i + 1 < size && line[i + 1] === line[i]) run++;
      else { if (run >= 5) score += 3 + run - 5; run = 1; }
    }
    const text = line.map(v => v ? 1 : 0).join('');
    for (const pattern of ['10111010000', '00001011101']) for (let at = text.indexOf(pattern); at >= 0; at = text.indexOf(pattern, at + 1)) score += 40;
  }
  for (let y = 0; y + 1 < size; y++) for (let x = 0; x + 1 < size; x++) {
    const v = modules[y][x];
    if (v === modules[y][x + 1] && v === modules[y + 1][x] && v === modules[y + 1][x + 1]) score += 3;
  }
  for (const row of modules) for (const v of row) if (v) dark++;
  return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}

/** An SVG of the code with a quiet zone of four modules, for <img> or inline use. */
export function qrSvg(text, {level = 'M', colour = '#1d2a20'} = {}) {
  const {size, modules} = qrCode(text, {level}), border = 4, total = size + border * 2, path = [];
  modules.forEach((row, y) => row.forEach((dark, x) => { if (dark) path.push(`M${x + border} ${y + border}h1v1h-1z`); }));
  // stroke="none" on each shape: drawn inline in the app, the page's own svg rule (a 1.6-unit stroke for icons) would
  // otherwise be inherited, swell every module and leave a black square no phone can read.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" fill="none" stroke="none"><rect width="100%" height="100%" fill="#fff" stroke="none"/><path fill="${colour}" stroke="none" d="${path.join('')}"/></svg>`;
}
