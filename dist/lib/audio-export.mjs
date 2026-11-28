// Turns a track into the file someone asked for: MP3 to send around, or WAV to keep every detail.
// MP3 is encoded in mp3-worker.js. A track that already is the asked-for format is handed over as it is, so a
// separated WAV saved as WAV, or an imported MP3 saved as MP3, loses nothing.
import {encodeWav} from './analysis.mjs?v=0.6';

export const FORMATS = {
  'mp3-192': {ext: 'mp3', kbps: 192},
  'mp3-320': {ext: 'mp3', kbps: 320},
  wav: {ext: 'wav'},
};
const STREAMABLE_RATES = [32000, 44100, 48000];

/** The PCM layout of a WAV, or null. bytes holds the start of the file. */
export function wavLayout(bytes, size) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 12 || view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) return null;
  let format = null;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const id = view.getUint32(at, false), length = view.getUint32(at + 4, true);
    if (id === 0x666d7420 && at + 24 <= view.byteLength) format = {code: view.getUint16(at + 8, true), channels: view.getUint16(at + 10, true), sampleRate: view.getUint32(at + 12, true), bits: view.getUint16(at + 22, true)};
    else if (id === 0x64617461) return format && {...format, offset: at + 8, bytes: Math.min(length || size, size - at - 8)};
    at += 8 + length + (length & 1);
  }
  return null;
}

/** 'wav', 'mp3' or '' from the first bytes. */
export function sniff(bytes) {
  const text = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return 'wav';
  let at = 0;
  // An ID3 tag may open an MP3, or now and then an AAC file; the first frame after it decides.
  if (bytes.length >= 10 && text(0, 3) === 'ID3') {
    at = 10 + ((bytes[6] & 127) << 21 | (bytes[7] & 127) << 14 | (bytes[8] & 127) << 7 | bytes[9] & 127);
    if (at + 2 > bytes.length) return 'mp3';
  }
  return at + 2 <= bytes.length && bytes[at] === 0xff && (bytes[at + 1] & 0xe6) === 0xe2 ? 'mp3' : '';
}

/**
 * MP3 from {channels, sampleRate} or {wav: Blob}, either with an optional skip (samples left out at the start).
 * onProgress gets 0–1. Aborting the signal stops the worker.
 */
export function encodeMp3(input, kbps, {onProgress, signal} = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('已取消', 'AbortError'));
    const worker = new Worker(new URL('../mp3-worker.js?v=0.10', import.meta.url));
    const finish = () => { worker.terminate(); signal?.removeEventListener('abort', abort); };
    const abort = () => { finish(); reject(new DOMException('已取消', 'AbortError')); };
    signal?.addEventListener('abort', abort, {once: true});
    worker.onmessage = ({data}) => {
      if (data.type === 'progress') onProgress?.(data.value);
      else if (data.type === 'done') { finish(); resolve(data.blob); }
      else if (data.type === 'error') { finish(); reject(new Error(data.message)); }
    };
    worker.onerror = event => { finish(); reject(new Error(event.message || 'MP3 编码器无法启动')); };
    const transfer = input.channels ? input.channels.map(channel => channel.buffer) : [];
    worker.postMessage({kbps, ...input}, transfer);
  });
}

/**
 * The track as a Blob in the given format. decode(blob) gives {channels, sampleRate} at 44.1 kHz with one or two
 * channels; it is only called when the track has to be decoded.
 */
export async function convertTrack(blob, format, {decode, onProgress, signal}) {
  const {kbps} = FORMATS[format] || FORMATS['mp3-192'];
  const head = new Uint8Array(await blob.slice(0, 65536).arrayBuffer()), kind = sniff(head);
  if (format === 'wav') {
    if (kind === 'wav') return blob;
    const {channels, sampleRate} = await decode(blob);
    return new Blob([encodeWav(channels, sampleRate)], {type: 'audio/wav'});
  }
  if (kind === 'mp3') return blob;
  const wav = kind === 'wav' ? wavLayout(head, blob.size) : null;
  const streamable = wav && [1, 0xfffe].includes(wav.code) && wav.bits === 16 && wav.channels <= 2 && STREAMABLE_RATES.includes(wav.sampleRate);
  return encodeMp3(streamable ? {wav: blob} : await decode(blob), kbps, {onProgress, signal});
}

/** A file name the phone, Windows and the browser all accept. */
export function fileName(title, suffix, ext) {
  const base = `${title || '听腔'}${suffix ? `-${suffix}` : ''}`.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 100);
  return `${base || '听腔'}.${ext}`;
}
