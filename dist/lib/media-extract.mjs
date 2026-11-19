// Takes the sound out of a video, so a recording someone filmed can be practised like any other.
//
// MP4, MOV, M4V and 3GP keep their sound as AAC packets plus an index (the moov box). The packets are copied into a new
// .m4a unchanged: nothing is decoded or re-encoded, so the sound is exactly the video's. Only the index is read here; the
// packets stay slices of the original File, so even a 2 GB video costs a few megabytes of memory.
//
// Anything else gives null: WebM and MKV, fragmented MP4 (whose index is spread through the file), or a codec other than
// AAC, Opus or FLAC. The caller then decodes the whole file instead.

const CONTAINERS = new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'uuid', 'pnot', 'styp', 'sidx', 'moof', 'mfra', 'meta', 'junk', 'PICT']);
const COPYABLE = new Set(['mp4a', 'Opus', 'fLaC']);
const MAX_INDEX = 96 * 1024 * 1024;

/** Thrown when the file is a video the extractor understood, but it has no sound at all. */
export class NoSoundError extends Error {
  constructor() { super('这个视频里没有声音。'); this.name = 'NoSoundError'; }
}

/** Whether a picked or dropped file should go through the video path. WebM is audio as often as video, so only its type decides. */
export function isVideoFile(file) {
  return /^video\//i.test(file?.type || '') || /\.(?:mp4|m4v|mov|qt|3gp|3g2|mkv|avi|flv|wmv|ts|mts|m2ts|mpe?g)$/i.test(file?.name || '');
}

const fourcc = (view, at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
const read = async (file, start, end) => new DataView(await file.slice(start, end).arrayBuffer());

/** Boxes directly inside [start, end) of view. */
function* boxes(view, start, end) {
  for (let at = start; at + 8 <= end;) {
    let size = view.getUint32(at), header = 8;
    if (size === 1) {
      if (at + 16 > end) return;
      size = Number(view.getBigUint64(at + 8)); header = 16;
    } else if (size === 0) size = end - at;
    if (size < header || at + size > end) return;
    yield {type: fourcc(view, at + 4), start: at, end: at + size, body: at + header};
    at += size;
  }
}
const find = (view, parent, type) => { for (const box of boxes(view, parent.body, parent.end)) if (box.type === type) return box; return null; };
const path = (view, parent, ...types) => types.reduce((box, type) => box && find(view, box, type), parent);

/** The file's top-level boxes, read one header at a time. Null when it is not an ISO base media file. */
async function topLevel(file) {
  const found = [];
  for (let at = 0; at + 8 <= file.size && found.length < 100000;) {
    const view = await read(file, at, Math.min(file.size, at + 16));
    const type = fourcc(view, 4);
    if (!found.length && !CONTAINERS.has(type)) return null;
    let size = view.getUint32(0), header = 8;
    if (size === 1) { if (view.byteLength < 16) break; size = Number(view.getBigUint64(8)); header = 16; }
    else if (size === 0) size = file.size - at;
    if (size < header) break;
    // A recording cut off mid-write ends in a short box; whatever came before it may still be usable.
    found.push({type, start: at, end: Math.min(file.size, at + size)});
    // Fragmented files have thousands of these and are left to the decoder anyway.
    if (type === 'moof') break;
    at += size;
  }
  return found;
}

/** The first enabled sound track's sample tables, read from the moov box. */
function soundTrack(view, moov) {
  let sound = false, fallback = null;
  for (const trak of boxes(view, moov.body, moov.end)) {
    if (trak.type !== 'trak') continue;
    const hdlr = path(view, trak, 'mdia', 'hdlr');
    if (!hdlr || fourcc(view, hdlr.body + 8) !== 'soun') continue;
    sound = true;
    const stbl = path(view, trak, 'mdia', 'minf', 'stbl'), mdhd = path(view, trak, 'mdia', 'mdhd'), tkhd = find(view, trak, 'tkhd');
    if (!stbl || !mdhd) continue;
    const tables = {stbl, mdhd, dref: path(view, trak, 'mdia', 'minf', 'dinf', 'dref')};
    for (const type of ['stsd', 'stts', 'stsc', 'stsz', 'stz2', 'stco', 'co64', 'ctts']) tables[type] = find(view, stbl, type);
    if (!tables.stsd || !tables.stts || !tables.stsc || !(tables.stsz || tables.stz2) || !(tables.stco || tables.co64)) continue;
    const enabled = !tkhd || (view.getUint32(tkhd.body) & 1) === 1;
    if (enabled) return {...tables, sound};
    fallback ??= tables;
  }
  return fallback ? {...fallback, sound} : {sound};
}

/** Byte ranges of the track's chunks in the source file, in order. */
function chunkRanges(view, track) {
  const {stsc, stsz, stco, co64} = track;
  const chunkCount = view.getUint32((stco || co64).body + 4);
  const offsets = new Float64Array(chunkCount);
  for (let i = 0; i < chunkCount; i++) offsets[i] = stco ? view.getUint32(stco.body + 8 + i * 4) : Number(view.getBigUint64(co64.body + 8 + i * 8));
  const fixed = view.getUint32(stsz.body + 4), sampleCount = view.getUint32(stsz.body + 8);
  // A size of 1 is QuickTime's way of saying "work it out from the sound description"; leave those files to the decoder.
  if (fixed === 1) return null;
  const sizeOf = fixed ? () => fixed : i => view.getUint32(stsz.body + 12 + i * 4);
  if (!fixed && stsz.body + 12 + sampleCount * 4 > stsz.end) return null;
  const runs = [], entries = view.getUint32(stsc.body + 4);
  for (let i = 0; i < entries; i++) {
    const at = stsc.body + 8 + i * 12;
    runs.push({first: view.getUint32(at), samples: view.getUint32(at + 4)});
  }
  const ranges = [];
  let sample = 0;
  for (let r = 0; r < runs.length; r++) {
    const last = r + 1 < runs.length ? runs[r + 1].first - 1 : chunkCount;
    for (let chunk = runs[r].first; chunk <= last && chunk <= chunkCount; chunk++) {
      let length = 0;
      for (let n = 0; n < runs[r].samples; n++) length += sizeOf(sample++);
      ranges.push({start: offsets[chunk - 1], length});
    }
  }
  return sample === sampleCount && sampleCount > 0 ? ranges : null;
}

// ----- Writing the .m4a -----

function box(type, ...parts) {
  const bytes = parts.map(part => part instanceof Uint8Array ? part : Uint8Array.from(part));
  const size = 8 + bytes.reduce((sum, part) => sum + part.length, 0), out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let at = 8;
  for (const part of bytes) { out.set(part, at); at += part.length; }
  return out;
}
const u16 = n => [n >>> 8 & 255, n & 255];
const u32 = n => [n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255];
const u64 = n => [...u32(Math.floor(n / 2 ** 32)), ...u32(n >>> 0)];
const tag = text => [...text].map(c => c.charCodeAt(0));
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);
const copy = (view, b) => new Uint8Array(view.buffer, view.byteOffset + b.start, b.end - b.start);

function movieHeader(timescale, duration) {
  const long = duration >= 2 ** 32;
  return box('mvhd', ...(long ? [[1, 0, 0, 0], u64(0), u64(0), u32(timescale), u64(duration)] : [[0, 0, 0, 0], u32(0), u32(0), u32(timescale), u32(duration)]),
    u32(0x00010000), u16(0x0100), new Uint8Array(10), MATRIX, new Uint8Array(24), u32(2));
}
function trackHeader(duration) {
  const long = duration >= 2 ** 32;
  return box('tkhd', ...(long ? [[1, 0, 0, 3], u64(0), u64(0), u32(1), u32(0), u64(duration)] : [[0, 0, 0, 3], u32(0), u32(0), u32(1), u32(0), u32(duration)]),
    new Uint8Array(8), u16(0), u16(0), u16(0x0100), u16(0), MATRIX, u32(0), u32(0));
}
function mediaHeader(timescale, duration, language) {
  const long = duration >= 2 ** 32;
  return box('mdhd', ...(long ? [[1, 0, 0, 0], u64(0), u64(0), u32(timescale), u64(duration)] : [[0, 0, 0, 0], u32(0), u32(0), u32(timescale), u32(duration)]), u16(language), u16(0));
}

/**
 * The video's sound as an .m4a File, or null when this file needs decoding instead.
 * Throws NoSoundError for an MP4/MOV the extractor read fine but that has no sound track.
 */
export async function extractSound(file, name = 'sound.m4a') {
  const top = await topLevel(file);
  if (!top || top.some(b => b.type === 'moof')) return null;
  const moovBox = top.find(b => b.type === 'moov');
  if (!moovBox || moovBox.end - moovBox.start > MAX_INDEX) return null;
  const view = await read(file, moovBox.start, moovBox.end);
  const moov = {start: 0, end: view.byteLength, body: 8};
  if (view.getUint32(0) === 1) moov.body = 16;
  if (find(view, moov, 'mvex') || find(view, moov, 'cmov')) return null;
  const track = soundTrack(view, moov);
  if (!track.stbl) { if (track.sound) return null; throw new NoSoundError(); }
  if (track.stz2 && !track.stsz) return null;
  // The first sample description says what the sound is; only codecs the page can decode are copied.
  if (!COPYABLE.has(fourcc(view, track.stsd.body + 12))) return null;
  // Samples kept in another file (old QuickTime reference movies) are not here to copy.
  if (track.dref && view.getUint32(track.dref.body + 4) > 0 && (view.getUint32(track.dref.body + 8 + 8) & 1) !== 1) return null;
  const ranges = chunkRanges(view, track);
  if (!ranges || ranges.some(r => r.start + r.length > file.size)) return null;

  const mdhdVersion = view.getUint8(track.mdhd.body);
  const timescale = view.getUint32(track.mdhd.body + (mdhdVersion === 1 ? 20 : 12));
  const language = view.getUint16(track.mdhd.body + (mdhdVersion === 1 ? 32 : 20));
  // The decode table is the reliable length: some recorders leave mdhd's duration at zero.
  let duration = 0;
  for (let i = 0, n = view.getUint32(track.stts.body + 4); i < n; i++) duration += view.getUint32(track.stts.body + 8 + i * 8) * view.getUint32(track.stts.body + 12 + i * 8);
  if (!timescale || !duration) return null;

  // QuickTime sound descriptions differ from MP4's, so a .mov's sound stays marked as QuickTime.
  const quicktime = top[0].type !== 'ftyp' || fourcc(await read(file, top[0].start + 8, top[0].start + 12), 0) === 'qt  ';
  const ftyp = quicktime ? box('ftyp', tag('qt  '), u32(0x200), tag('qt  ')) : box('ftyp', tag('M4A '), u32(0x200), tag('M4A isommp42'));
  const total = ranges.reduce((sum, r) => sum + r.length, 0);
  const mdatHeader = Uint8Array.from(total + 8 >= 2 ** 32 ? [...u32(1), ...tag('mdat'), ...u64(total + 16)] : [...u32(total + 8), ...tag('mdat')]);
  const stbl = offsets => box('stbl', copy(view, track.stsd), copy(view, track.stts), ...(track.ctts ? [copy(view, track.ctts)] : []), copy(view, track.stsc), copy(view, track.stsz), offsets);
  const minf = offsets => box('minf', box('smhd', u32(0), u32(0)), box('dinf', box('dref', u32(0), u32(1), box('url ', u32(1)))), stbl(offsets));
  const moovFor = offsets => box('moov', movieHeader(timescale, duration), box('trak', trackHeader(duration),
    box('mdia', mediaHeader(timescale, duration, language), box('hdlr', u32(0), u32(0), tag('soun'), new Uint8Array(12), tag('SoundHandler'), [0]), minf(offsets))));
  // The chunk table holds absolute offsets, which depend on how big moov itself is; its size does not depend on the values.
  const wide = ftyp.length + total + 4096 + ranges.length * 8 >= 2 ** 32;
  const offsetTable = values => wide ? box('co64', u32(0), u32(values.length), ...values.map(u64)) : box('stco', u32(0), u32(values.length), ...values.map(u32));
  const probe = moovFor(offsetTable(ranges.map(() => 0)));
  let position = ftyp.length + probe.length + mdatHeader.length;
  const offsets = ranges.map(r => { const at = position; position += r.length; return at; });
  const moovOut = moovFor(offsetTable(offsets));

  // Neighbouring chunks become one slice; in a video they rarely touch, in an audio-only MP4 they nearly always do.
  const slices = [];
  for (const r of ranges) {
    const last = slices.at(-1);
    if (last && last.end === r.start) last.end += r.length; else slices.push({start: r.start, end: r.start + r.length});
  }
  return new File([ftyp, moovOut, mdatHeader, ...slices.map(s => file.slice(s.start, s.end))], name, {type: 'audio/mp4'});
}
