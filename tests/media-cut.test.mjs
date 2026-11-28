// Cutting MP3 and WAV without decoding (dist/lib/media-cut.mjs), on files built here byte by byte.
import assert from 'node:assert/strict';
import test from 'node:test';
import {cutSound, cuttable, mp3Frame, soundKind} from '../dist/lib/media-cut.mjs';

/** MPEG-1 Layer III, 128 kbps, 44.1 kHz: 417 bytes, or 418 with the padding bit. Frame i is filled with byte i. */
function mp3({frames = 100, id3 = 0, junkAfter = -1} = {}) {
  const parts = [];
  if (id3) { const tag = new Uint8Array(10 + id3); tag.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, id3 >> 7 & 127, id3 & 127]); parts.push(tag); }
  for (let i = 0; i < frames; i++) {
    const padding = i % 3 === 0 ? 1 : 0, frame = new Uint8Array(417 + padding).fill(i & 255);
    frame.set([0xff, 0xfb, 0x90 | padding << 1, 0x64]);
    parts.push(frame);
    // Bytes that look like a frame start but are not followed by one.
    if (i === junkAfter) parts.push(Uint8Array.from([0xff, 0xfb, 0x90, 0x64, 1, 2, 3]));
  }
  return new File(parts, 'a.mp3', {type: 'audio/mpeg'});
}
const FRAME = 1152 / 44100;
const frameOf = async file => [...new Uint8Array(await file.arrayBuffer())].filter((b, i, all) => b === 0xff && (all[i + 1] & 0xe0) === 0xe0).length;

test('MP3 frame headers are read for MPEG-1 and MPEG-2 Layer III', () => {
  assert.deepEqual(mp3Frame(Uint8Array.from([0xff, 0xfb, 0x90, 0x64]), 0), {length: 417, samples: 1152, sampleRate: 44100});
  assert.deepEqual(mp3Frame(Uint8Array.from([0xff, 0xfb, 0x92, 0x64]), 0), {length: 418, samples: 1152, sampleRate: 44100});
  // MPEG-2, 64 kbps, 22.05 kHz: 72 × 64000 / 22050 = 208 bytes, 576 samples.
  assert.deepEqual(mp3Frame(Uint8Array.from([0xff, 0xf3, 0x80, 0x64]), 0), {length: 208, samples: 576, sampleRate: 22050});
  assert.equal(mp3Frame(Uint8Array.from([0xff, 0xfd, 0x90, 0x64]), 0), null, 'Layer II');
  assert.equal(mp3Frame(Uint8Array.from([0xff, 0xfb, 0xf0, 0x64]), 0), null, 'bad bitrate');
});

test('an MP3 is cut at frame boundaries, past an ID3 tag and a false sync', async () => {
  const file = mp3({id3: 300, junkAfter: 20});
  const cut = await cutSound(file, 10.5 * FRAME, 30 * FRAME, '一段');
  assert.equal(cut.name, '一段.mp3'); assert.equal(cut.type, 'audio/mpeg');
  const bytes = new Uint8Array(await cut.arrayBuffer());
  // Frames 10 to 29: the one the start falls in, up to the one the end falls before.
  assert.equal(bytes[4], 10); assert.equal(bytes.at(-1), 29);
  assert.equal(await frameOf(cut), 20 + 1, '20 frames, plus the false sync after frame 20');
});

test('an MP3 cut can run to the end', async () => {
  const cut = await cutSound(mp3(), 90 * FRAME, 1000, 'tail');
  assert.equal(await frameOf(cut), 10);
});

/** 16-bit stereo 8 kHz with an extra chunk before the data; sample frame i holds value i. */
function wav(frames = 8000) {
  const fmt = new Uint8Array(24), view = new DataView(fmt.buffer);
  fmt.set([102, 109, 116, 32]); view.setUint32(4, 16, true); view.setUint16(8, 1, true); view.setUint16(10, 2, true);
  view.setUint32(12, 8000, true); view.setUint32(16, 32000, true); view.setUint16(20, 4, true); view.setUint16(22, 16, true);
  const list = Uint8Array.from([76, 73, 83, 84, 4, 0, 0, 0, 1, 2, 3, 4]);
  const data = new Int16Array(frames * 2); for (let i = 0; i < frames; i++) data[2 * i] = data[2 * i + 1] = i;
  const head = new Uint8Array(12 + 8), hv = new DataView(head.buffer);
  head.set([82, 73, 70, 70]); hv.setUint32(4, 4 + fmt.length + list.length + 8 + data.byteLength, true); head.set([87, 65, 86, 69], 8);
  head.set([100, 97, 116, 97], 12); hv.setUint32(16, data.byteLength, true);
  return new File([head.subarray(0, 12), fmt, list, head.subarray(12), new Uint8Array(data.buffer)], 'a.wav', {type: 'audio/wav'});
}

test('a WAV is cut by bytes and keeps its format chunk', async () => {
  const cut = await cutSound(wav(), 0.25, 0.5, '一段');
  assert.equal(cut.name, '一段.wav');
  const bytes = new Uint8Array(await cut.arrayBuffer()), view = new DataView(bytes.buffer);
  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'RIFF'); assert.equal(view.getUint32(4, true), bytes.length - 8);
  assert.equal(String.fromCharCode(...bytes.subarray(12, 16)), 'fmt '); assert.equal(view.getUint16(22, true), 2);
  assert.equal(String.fromCharCode(...bytes.subarray(36, 40)), 'data');
  const samples = new Int16Array(bytes.buffer, 44, view.getUint32(40, true) / 2);
  assert.equal(samples.length, 2000 * 2); assert.equal(samples[0], 2000); assert.equal(samples.at(-1), 3999);
});

test('formats that need decoding are recognised as such', async () => {
  const ogg = new File([Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0])], 'a.ogg');
  assert.equal(await cuttable(ogg), false);
  assert.equal(await cutSound(ogg, 0, 1), null);
  assert.equal(soundKind(new Uint8Array(await mp3().slice(0, 64).arrayBuffer())), 'mp3');
  assert.equal(await cuttable(wav()), true);
});
