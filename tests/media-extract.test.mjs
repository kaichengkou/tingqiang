// Taking the sound out of a video (dist/lib/media-extract.mjs), on small MP4 files built here box by box.
import assert from 'node:assert/strict';
import test from 'node:test';
import {cutM4a, extractSound, isVideoFile, NoSoundError} from '../dist/lib/media-extract.mjs';

const tag = text => [...text].map(c => c.charCodeAt(0));
const u16 = n => [n >>> 8 & 255, n & 255];
const u32 = n => [n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255];
function box(type, ...parts) {
  const bytes = parts.map(part => part instanceof Uint8Array ? part : Uint8Array.from(part.flat ? part.flat() : part));
  const size = 8 + bytes.reduce((sum, part) => sum + part.length, 0), out = new Uint8Array(size);
  out.set(u32(size)); out.set(tag(type), 4);
  let at = 8;
  for (const part of bytes) { out.set(part, at); at += part.length; }
  return out;
}
const full = (type, ...parts) => box(type, u32(0), ...parts);
const table = (type, rows) => full(type, u32(rows.length), rows.flat());

/** Video and sound in alternating chunks, as a camera writes them. Sound sample i is filled with byte 100 + i. */
function movie({moovFirst = false, brand = 'isom', sound = true, codec = 'mp4a', fragmented = false, gap = false} = {}) {
  const video = [[900, 700], [800, 650], [750, 600]].map(chunk => chunk.map(length => new Uint8Array(length).fill(7)));
  const audio = [[300, 310, 320], [305, 315], [330, 299, 301, 302]];
  let n = 0;
  const audioBytes = audio.map(chunk => chunk.map(length => new Uint8Array(length).fill(100 + n++)));
  const ftyp = box('ftyp', tag(brand), u32(0x200), tag(brand));
  const layout = offsetBase => {
    const chunks = [], offsets = {video: [], audio: []};
    let at = offsetBase + 8;
    for (let c = 0; c < 3; c++) {
      offsets.video.push(at); for (const s of video[c]) { chunks.push(s); at += s.length; }
      if (sound) { offsets.audio.push(at); for (const s of audioBytes[c]) { chunks.push(s); at += s.length; } }
    }
    return {chunks, offsets, size: at - offsetBase};
  };
  const trak = (handler, entry, sizes, perChunk, offsets, timescale) => box('trak',
    full('tkhd', u32(0), u32(0), u32(handler === 'vide' ? 1 : 2), u32(0), u32(0), new Uint8Array(60)),
    box('mdia',
      full('mdhd', u32(0), u32(0), u32(timescale), u32(0), u16(0x55c4), u16(0)),
      full('hdlr', u32(0), tag(handler), new Uint8Array(12), tag('x'), [0]),
      box('minf', box('dinf', full('dref', u32(1), full('url ', []).map((v, i) => i === 11 ? 1 : v))),
        box('stbl',
          full('stsd', u32(1), box(entry, new Uint8Array(6), u16(1), new Uint8Array(20), box('esds', u32(0), [3, 4, 5]))),
          table('stts', gap && handler === 'soun' ? [[...u32(4), ...u32(1024)], [...u32(1), ...u32(50000)], [...u32(sizes.length - 5), ...u32(1024)]] : [[...u32(sizes.length), ...u32(1024)]]),
          table('stsc', perChunk.map((count, i) => [...u32(i + 1), ...u32(count), ...u32(1)])),
          full('stsz', u32(0), u32(sizes.length), sizes.map(u32)),
          table('stco', offsets.map(o => u32(o)))))));
  const moovFor = offsets => box('moov', full('mvhd', new Uint8Array(96)),
    trak('vide', 'avc1', video.flat().map(s => s.length), video.map(c => c.length), offsets.video, 15360),
    ...(sound ? [trak('soun', codec, audio.flat(), audio.map(c => c.length), offsets.audio, 44100)] : []),
    ...(fragmented ? [box('mvex', full('trex', new Uint8Array(20)))] : []));
  const probeMoov = moovFor({video: [0, 0, 0], audio: [0, 0, 0]});
  const base = moovFirst ? ftyp.length + probeMoov.length : ftyp.length;
  const {chunks, offsets, size} = layout(base);
  const mdat = box('mdat', ...chunks), moov = moovFor(offsets);
  assert.equal(mdat.length, size);
  const parts = moovFirst ? [ftyp, moov, mdat] : [ftyp, mdat, moov];
  return {file: new File(parts, 'video.mp4', {type: 'video/mp4'}), samples: audioBytes.flat()};
}

/** The samples of an extracted .m4a, read back through its own tables. */
async function samplesOf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer()), view = new DataView(bytes.buffer);
  const top = [];
  for (let at = 0; at < bytes.length; at += view.getUint32(at)) top.push({type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), at, size: view.getUint32(at)});
  const find = (from, to, type) => { for (let at = from; at < to; at += view.getUint32(at)) if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === type) return at; return -1; };
  const inside = (at, ...types) => types.reduce((position, type) => position < 0 ? -1 : find(position + 8, position + view.getUint32(position), type), at);
  const moov = top.find(b => b.type === 'moov').at, stbl = inside(moov, 'trak', 'mdia', 'minf', 'stbl');
  const stsz = find(stbl + 8, stbl + view.getUint32(stbl), 'stsz'), stco = find(stbl + 8, stbl + view.getUint32(stbl), 'stco'), stsc = find(stbl + 8, stbl + view.getUint32(stbl), 'stsc');
  const sizes = Array.from({length: view.getUint32(stsz + 16)}, (_, i) => view.getUint32(stsz + 20 + i * 4));
  const offsets = Array.from({length: view.getUint32(stco + 12)}, (_, i) => view.getUint32(stco + 16 + i * 4));
  const runs = Array.from({length: view.getUint32(stsc + 12)}, (_, i) => ({first: view.getUint32(stsc + 16 + i * 12), count: view.getUint32(stsc + 20 + i * 12)}));
  const out = [];
  let sample = 0;
  offsets.forEach((offset, c) => {
    const count = runs.filter(r => r.first <= c + 1).at(-1).count;
    for (let i = 0; i < count; i++) { out.push(bytes.subarray(offset, offset + sizes[sample])); offset += sizes[sample++]; }
  });
  return {top: top.map(b => b.type), brand: String.fromCharCode(...bytes.subarray(8, 12)), samples: out, handler: String.fromCharCode(...bytes.subarray(inside(moov, 'trak', 'mdia', 'hdlr') + 16, inside(moov, 'trak', 'mdia', 'hdlr') + 20))};
}

for (const moovFirst of [false, true]) test(`the sound is copied out unchanged (index ${moovFirst ? 'first' : 'last'})`, async () => {
  const {file, samples} = movie({moovFirst});
  const sound = await extractSound(file, '唱段.m4a');
  assert.equal(sound.name, '唱段.m4a'); assert.equal(sound.type, 'audio/mp4');
  const read = await samplesOf(sound);
  assert.deepEqual(read.top, ['ftyp', 'moov', 'mdat']);
  assert.equal(read.brand, 'M4A '); assert.equal(read.handler, 'soun');
  assert.equal(read.samples.length, samples.length);
  read.samples.forEach((s, i) => assert.deepEqual(s, samples[i], `sample ${i}`));
  // Only sound: the video's bytes are not carried along.
  assert.equal(sound.size, (await sound.arrayBuffer()).byteLength);
  assert.ok(sound.size < file.size / 2);
});

test('a QuickTime movie stays marked as QuickTime', async () => {
  const read = await samplesOf(await extractSound(movie({brand: 'qt  '}).file));
  assert.equal(read.brand, 'qt  ');
});

test('a video without sound says so', async () => {
  await assert.rejects(extractSound(movie({sound: false}).file), NoSoundError);
});

test('what cannot be copied is left to the decoder', async () => {
  assert.equal(await extractSound(movie({fragmented: true}).file), null);
  assert.equal(await extractSound(movie({codec: 'ac-3'}).file), null);
  const webm = new File([Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 0, 0, 0])], 'clip.webm');
  assert.equal(await extractSound(webm), null);
  assert.equal(await extractSound(new File([], 'empty.mp4')), null);
});

test('which files count as video', () => {
  for (const name of ['a.mp4', 'b.MOV', 'c.m4v', 'd.3gp', 'e.mkv']) assert.ok(isVideoFile(new File([], name)), name);
  for (const name of ['a.mp3', 'b.m4a', 'c.wav', 'd.webm', 'e.tqproj']) assert.ok(!isVideoFile(new File([], name)), name);
  assert.ok(isVideoFile(new File([], 'clip.webm', {type: 'video/webm'})));
});

// Each test sound sample lasts 1024 / 44100 s.
const SAMPLE = 1024 / 44100;
test('a stretch is cut sample for sample, from the video and from its extracted sound', async () => {
  const {file, samples} = movie();
  for (const source of [file, await extractSound(file)]) {
    const cut = await cutM4a(source, 2.5 * SAMPLE, 6 * SAMPLE, '一段.m4a');
    assert.equal(cut.name, '一段.m4a'); assert.equal(cut.type, 'audio/mp4');
    const read = await samplesOf(cut);
    assert.deepEqual(read.top, ['ftyp', 'moov', 'mdat']);
    // Samples 2 to 5: the one the start falls in, up to the one the end falls before.
    assert.equal(read.samples.length, 4);
    read.samples.forEach((s, i) => assert.deepEqual(s, samples[2 + i], `sample ${2 + i}`));
  }
});

test('a cut can reach the very end, and an empty or impossible stretch gives null', async () => {
  const {file, samples} = movie();
  const read = await samplesOf(await cutM4a(file, 7 * SAMPLE, 99));
  assert.deepEqual(read.samples, samples.slice(7));
  assert.equal(await cutM4a(file, 99, 100), null);
  assert.equal(await cutM4a(movie({fragmented: true}).file, 0, 1), null);
});

/** The stts rows of an .m4a made here. */
async function timesOf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer()), view = new DataView(bytes.buffer);
  for (let at = 0; at + 8 < bytes.length; at++) {
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) !== 'stts') continue;
    return Array.from({length: view.getUint32(at + 12)}, (_, i) => [view.getUint32(at + 16 + i * 8), view.getUint32(at + 20 + i * 8)]);
  }
  return null;
}
test('a pause left between joined recordings is closed, so the clock matches the sound', async () => {
  const {file} = movie({gap: true});
  assert.deepEqual(await timesOf(await extractSound(file)), [[9, 1024]]);
  // Cutting still finds samples on the file's own clock, where the pause is: sample 5 starts at (4 × 1024 + 50000) / 44100 s.
  const cut = await cutM4a(file, (4 * 1024 + 50000 + 10) / 44100, 99);
  assert.deepEqual(await timesOf(cut), [[4, 1024]]);
  assert.equal((await samplesOf(cut)).samples[0][0], 105);
});
