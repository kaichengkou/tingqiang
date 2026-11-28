// QR codes (dist/lib/qr.mjs), checked by reading them back with a reader written separately here: format bits, mask,
// zigzag order, block interleaving and Reed–Solomon syndromes, then the byte-mode text itself.
import assert from 'node:assert/strict';
import test from 'node:test';
import {qrCode, qrSvg} from '../dist/lib/qr.mjs';

const BLOCKS = {
  L: [[7, [1, 19]], [10, [1, 34]], [15, [1, 55]], [20, [1, 80]], [26, [1, 108]], [18, [2, 68]], [20, [2, 78]], [24, [2, 97]], [30, [2, 116]], [18, [2, 68], [2, 69]]],
  M: [[10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]], [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]]],
};
const ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;

function read({size, modules}) {
  const version = (size - 17) / 4, at = (x, y) => modules[y][x];
  // Format: 15 bits around the top-left finder, matched against every valid word.
  const bits = [];
  for (let i = 0; i <= 5; i++) bits.push(at(8, i));
  bits.push(at(8, 7), at(8, 8), at(7, 8));
  for (let i = 9; i < 15; i++) bits.push(at(14 - i, 8));
  const word = bits.reduce((sum, bit, i) => sum | (bit ? 1 << i : 0), 0);
  let format = null;
  for (const [level, code] of [['L', 1], ['M', 0]]) for (let mask = 0; mask < 8; mask++) {
    const data = code << 3 | mask;
    let rem = data; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    if (((data << 10 | rem) ^ 0x5412) === word) format = {level, mask};
  }
  assert.ok(format, 'format bits are a valid word');
  // Which modules are not data.
  const reserved = Array.from({length: size}, () => new Array(size).fill(false)), mark = (x, y) => { if (x >= 0 && y >= 0 && x < size && y < size) reserved[y][x] = true; };
  for (const [x0, y0] of [[0, 0], [size - 8, 0], [0, size - 8]]) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) mark(x0 + x, y0 + y);
  for (let i = 0; i < size; i++) { mark(6, i); mark(i, 6); }
  for (let i = 0; i < 9; i++) { mark(8, i); mark(i, 8); }
  for (let i = 0; i < 8; i++) { mark(size - 1 - i, 8); mark(8, size - 1 - i); }
  const c = ALIGNMENT[version - 1];
  for (const x of c) for (const y of c) {
    if ((x === 6 && y === 6) || (x === 6 && y === c.at(-1)) || (x === c.at(-1) && y === 6)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) mark(x + dx, y + dy);
  }
  if (version >= 7) for (let i = 0; i < 18; i++) { mark(size - 11 + i % 3, Math.floor(i / 3)); mark(Math.floor(i / 3), size - 11 + i % 3); }
  const masks = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
    (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
  const stream = [];
  for (let right = size - 1, upward = true; right > 0; right -= 2, upward = !upward) {
    if (right === 6) right--;
    for (let k = 0; k < size; k++) {
      const y = upward ? size - 1 - k : k;
      for (const x of [right, right - 1]) if (!reserved[y][x]) stream.push(at(x, y) !== masks[format.mask](x, y));
    }
  }
  const bytes = [];
  for (let i = 0; i + 8 <= stream.length; i += 8) bytes.push(stream.slice(i, i + 8).reduce((v, b) => v << 1 | b, 0));
  // Undo the interleaving and check each block's error correction.
  const [ec, ...groups] = BLOCKS[format.level][version - 1], lengths = groups.flatMap(([n, len]) => Array(n).fill(len));
  const blocks = lengths.map(() => []);
  let p = 0;
  for (let i = 0; i < Math.max(...lengths); i++) lengths.forEach((len, b) => { if (i < len) blocks[b].push(bytes[p++]); });
  for (let i = 0; i < ec; i++) blocks.forEach(block => block.push(bytes[p++]));
  for (const block of blocks) for (let i = 0; i < ec; i++) {
    let syndrome = 0; for (const byte of block) syndrome = mul(syndrome, EXP[i]) ^ byte;
    assert.equal(syndrome, 0, `syndrome ${i}`);
  }
  const data = blocks.flatMap((block, b) => block.slice(0, lengths[b])), bitsOf = data.flatMap(byte => Array.from({length: 8}, (_, i) => (byte >>> (7 - i)) & 1));
  const take = n => { const v = bitsOf.splice(0, n).reduce((a, b) => a << 1 | b, 0); return v; };
  assert.equal(take(4), 4, 'byte mode');
  const length = take(version < 10 ? 8 : 16);
  return {format, text: new TextDecoder().decode(Uint8Array.from({length}, () => take(8)))};
}

test('codes read back to their text, at every size used', () => {
  for (const text of ['https://kaichengkou.github.io/tingqiang/', '听腔 · 京剧唱腔练习', 'A', 'x'.repeat(150), 'https://kaichengkou.github.io/tingqiang/?from=app&v=0.10.0']) {
    for (const level of ['L', 'M']) {
      const code = qrCode(text, {level});
      assert.equal(code.size, code.version * 4 + 17);
      const back = read(code);
      assert.equal(back.text, text); assert.equal(back.format.level, level); assert.equal(back.format.mask, code.mask);
    }
  }
});

test('finders, timing and the dark module are where readers look for them', () => {
  const {size, modules} = qrCode('https://kaichengkou.github.io/tingqiang/');
  for (const [x0, y0] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    for (let i = 0; i < 7; i++) assert.ok(modules[y0][x0 + i] && modules[y0 + 6][x0 + i] && modules[y0 + i][x0] && modules[y0 + i][x0 + 6]);
    assert.ok(modules[y0 + 3][x0 + 3] && !modules[y0 + 1][x0 + 1]);
  }
  for (let i = 8; i < size - 8; i++) assert.equal(modules[6][i], i % 2 === 0);
  assert.ok(modules[size - 8][8]);
});

test('too long a link is refused, and the SVG has a quiet zone', () => {
  assert.throws(() => qrCode('x'.repeat(300)), /链接太长/);
  const svg = qrSvg('https://kaichengkou.github.io/tingqiang/');
  assert.match(svg, /^<svg[^>]+viewBox="0 0 37 37"/);
});
