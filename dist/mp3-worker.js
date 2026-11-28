// Encodes sound to MP3 away from the page, so a long track never stalls playback or the interface.
// The encoder is lamejs 1.2.1 (LGPL-3.0), kept unmodified in its own file: licenses/lamejs-LGPL-3.0.txt.
// A classic worker, because lamejs is a plain script that defines a global, not a module.
//
// Input, as one message: {kbps, channels: [Float32Array, ...], sampleRate} or {kbps, wav: Blob}, plus an optional skip:
// that many samples are left out at the start (lib/storage-compact.mjs uses it to cancel the MP3 delay).
// A 16-bit WAV is read a piece at a time, so a long separated track is never held in memory a second time.
// Replies: {type: 'progress', value} now and then, then {type: 'done', blob} or {type: 'error', message}.
'use strict';
importScripts('vendor/lame.all.js?v=1.2.1');

const FRAMES = 1152 * 48;

function int16(source, from, to) {
  const out = new Int16Array(to - from);
  for (let i = from; i < to; i++) {
    const v = source[i];
    out[i - from] = v <= -1 ? -32768 : v >= 1 ? 32767 : v < 0 ? v * 32768 : v * 32767;
  }
  return out;
}

function wavLayout(view, size) {
  if (view.byteLength < 12 || view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) throw new Error('不是 WAV 文件');
  let format = null;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const id = view.getUint32(at, false), length = view.getUint32(at + 4, true);
    if (id === 0x666d7420) format = {code: view.getUint16(at + 8, true), channels: view.getUint16(at + 10, true), sampleRate: view.getUint32(at + 12, true), bits: view.getUint16(at + 22, true)};
    // A WAV written while recording may give its data a placeholder length; the file's end is the true one.
    else if (id === 0x64617461) return format && {...format, offset: at + 8, bytes: Math.min(length || size, size - at - 8)};
    at += 8 + length + (length & 1);
  }
  throw new Error('WAV 文件缺少音频数据');
}

async function encode({kbps, channels, sampleRate, wav, skip = 0}) {
  let layout = null, frames;
  if (wav) {
    layout = wavLayout(new DataView(await wav.slice(0, 65536).arrayBuffer()), wav.size);
    if (![1, 0xfffe].includes(layout.code) || layout.bits !== 16 || layout.channels < 1 || layout.channels > 2) throw new Error('只支持 16 位单声道或立体声 WAV');
    ({sampleRate} = layout);
    frames = Math.floor(layout.bytes / (2 * layout.channels));
  } else frames = channels[0].length;
  const count = wav ? layout.channels : Math.min(2, channels.length);
  const encoder = new lamejs.Mp3Encoder(count, sampleRate, kbps), parts = [];
  const first = Math.max(0, Math.min(frames, Math.floor(skip) || 0));
  let reported = 0;
  for (let from = first; from < frames; from += FRAMES) {
    const to = Math.min(frames, from + FRAMES);
    let left, right;
    if (wav) {
      const start = layout.offset + from * 2 * count, pcm = new Int16Array(await wav.slice(start, start + (to - from) * 2 * count).arrayBuffer());
      if (count === 1) left = pcm;
      else {
        left = new Int16Array(to - from); right = new Int16Array(to - from);
        for (let i = 0; i < left.length; i++) { left[i] = pcm[2 * i]; right[i] = pcm[2 * i + 1]; }
      }
    } else {
      left = int16(channels[0], from, to);
      if (count === 2) right = int16(channels[1], from, to);
    }
    const chunk = count === 2 ? encoder.encodeBuffer(left, right) : encoder.encodeBuffer(left);
    if (chunk.length) parts.push(chunk);
    const now = Date.now();
    if (now - reported > 200) { reported = now; self.postMessage({type: 'progress', value: (to - first) / Math.max(1, frames - first)}); }
  }
  const tail = encoder.flush();
  if (tail.length) parts.push(tail);
  return new Blob(parts, {type: 'audio/mpeg'});
}

self.onmessage = async ({data}) => {
  try { self.postMessage({type: 'done', blob: await encode(data)}); }
  catch (error) { self.postMessage({type: 'error', message: String(error && error.message || error)}); }
};
