// Cuts a stretch out of a recording without decoding it, so a two-hour 录像 can be trimmed to the 唱段 on a phone:
// MP4/M4A/MOV by their sample tables (lib/media-extract.mjs), MP3 at frame boundaries, WAV by bytes. Other formats give
// null, and the caller decodes instead when the file is small enough for that.
import {cutM4a} from './media-extract.mjs';

const BITRATES = {1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]};
const RATES = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000]};

/** An MPEG audio Layer III frame header at bytes[at]: {length, samples, sampleRate}, or null. */
export function mp3Frame(bytes, at) {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) return null;
  const version = bytes[at + 1] >> 3 & 3, layer = bytes[at + 1] >> 1 & 3, bitrateIndex = bytes[at + 2] >> 4, rateIndex = bytes[at + 2] >> 2 & 3, padding = bytes[at + 2] >> 1 & 1;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const bitrate = BITRATES[version === 3 ? 1 : 2][bitrateIndex] * 1000, sampleRate = RATES[version][rateIndex], samples = version === 3 ? 1152 : 576;
  return {length: Math.floor(samples / 8 * bitrate / sampleRate) + padding, samples, sampleRate};
}

/** Reads a Blob forward in windows, so a long MP3 is scanned without holding all of it. */
function reader(blob) {
  let start = 0, bytes = new Uint8Array(0);
  return async (at, length) => {
    if (at < start || at + length > start + bytes.length) {
      start = at; bytes = new Uint8Array(await blob.slice(at, Math.min(blob.size, at + Math.max(length, 2 * 1024 * 1024))).arrayBuffer());
    }
    return {bytes, offset: at - start};
  };
}

/** Byte offsets of the first frames at or after start and end, walking the frames (CBR or VBR alike). */
export async function mp3Cut(blob, start, end) {
  const read = reader(blob);
  let at = 0, time = 0, from = -1;
  const head = (await read(0, 10)).bytes;
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) at = 10 + ((head[6] & 127) << 21 | (head[7] & 127) << 14 | (head[8] & 127) << 7 | head[9] & 127);
  for (let misses = 0; at + 4 <= blob.size;) {
    const {bytes, offset} = await read(at, 8192);
    const frame = mp3Frame(bytes, offset);
    // A false sync inside the audio is told apart by the next frame not following it.
    let next = frame && at + frame.length + 4 <= blob.size ? await read(at + frame.length, 4) : null;
    if (!frame || (next && !mp3Frame(next.bytes, next.offset))) {
      if (++misses > 1024 * 1024) break;
      at++; continue;
    }
    misses = 0;
    // A microsecond of slack, so a stretch that starts or ends exactly on a frame boundary does not take one frame too many.
    if (from < 0 && time + frame.samples / frame.sampleRate > start + 1e-6) from = at;
    if (time + 1e-6 >= end) return from < 0 ? null : {from, to: at};
    time += frame.samples / frame.sampleRate; at += frame.length;
  }
  return from < 0 ? null : {from, to: Math.min(at, blob.size)};
}

/** The fmt and data chunks of a WAV, or null. */
function wavChunks(bytes, size) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), text = at => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || text(0) !== 'RIFF' || text(8) !== 'WAVE') return null;
  let fmt = null;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = text(at), length = view.getUint32(at + 4, true);
    if (id === 'fmt ') fmt = {start: at, end: at + 8 + length, blockAlign: view.getUint16(at + 20, true), sampleRate: view.getUint32(at + 12, true)};
    else if (id === 'data') return fmt && fmt.blockAlign ? {fmt, data: at + 8, bytes: Math.min(length || size, size - at - 8)} : null;
    at += 8 + length + (length & 1);
  }
  return null;
}

/** 'wav', 'mp4', 'mp3' or '' from the first bytes. */
export function soundKind(bytes) {
  const text = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return 'wav';
  if (bytes.length >= 8 && ['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide'].includes(text(4, 8))) return 'mp4';
  let at = 0;
  if (bytes.length >= 10 && text(0, 3) === 'ID3') at = 10 + ((bytes[6] & 127) << 21 | (bytes[7] & 127) << 14 | (bytes[8] & 127) << 7 | bytes[9] & 127);
  if (at + 4 > bytes.length) return at ? 'mp3' : '';
  return mp3Frame(bytes, at) ? 'mp3' : '';
}

/** Whether cutSound can trim this without decoding. */
export async function cuttable(blob) { return !!soundKind(new Uint8Array(await blob.slice(0, 65536).arrayBuffer())); }

/**
 * [start, end) seconds of blob as a File named name (its extension is set here), or null for a format this cannot cut
 * without decoding.
 */
export async function cutSound(blob, start, end, name = '截取') {
  const head = new Uint8Array(await blob.slice(0, 65536).arrayBuffer()), kind = soundKind(head);
  if (kind === 'mp4') return cutM4a(blob, start, end, `${name}.m4a`);
  if (kind === 'mp3') {
    const range = await mp3Cut(blob, start, end);
    return range && new File([blob.slice(range.from, range.to)], `${name}.mp3`, {type: 'audio/mpeg'});
  }
  if (kind === 'wav') {
    const chunks = wavChunks(head, blob.size);
    if (!chunks) return null;
    const {fmt, data, bytes} = chunks, frame = fmt.blockAlign;
    const from = Math.min(bytes, Math.floor(start * fmt.sampleRate) * frame), to = Math.min(bytes, Math.ceil(end * fmt.sampleRate) * frame);
    if (to <= from) return null;
    const header = new Uint8Array(12 + (fmt.end - fmt.start) + 8), view = new DataView(header.buffer);
    header.set([82, 73, 70, 70], 0); view.setUint32(4, header.length - 8 + (to - from), true); header.set([87, 65, 86, 69], 8);
    header.set(head.subarray(fmt.start, fmt.end), 12);
    header.set([100, 97, 116, 97], 12 + fmt.end - fmt.start); view.setUint32(16 + fmt.end - fmt.start, to - from, true);
    return new File([header, blob.slice(data + from, data + to)], `${name}.wav`, {type: 'audio/wav'});
  }
  return null;
}
