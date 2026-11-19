// The MP3 worker (dist/mp3-worker.js), run here as plain scripts with a stand-in for the worker's global scope.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {encodeWav} from '../dist/lib/analysis.mjs';

const source = name => readFileSync(new URL(`../dist/${name}`, import.meta.url), 'utf8');
function worker() {
  const replies = [];
  const scope = {Blob, Date, Math, Error, String, Number, Int16Array, Int8Array, Int32Array, Float32Array, Float64Array, Uint8Array, DataView, Array, Object, console};
  scope.self = {postMessage: message => replies.push(message)};
  scope.importScripts = url => { assert.match(url, /^vendor\/lame\.all\.js/); vm.runInContext(source('vendor/lame.all.js'), scope); };
  vm.createContext(scope);
  vm.runInContext(source('mp3-worker.js'), scope);
  return {
    async run(data) {
      await scope.self.onmessage({data});
      return {result: replies.at(-1), progress: replies.filter(r => r.type === 'progress')};
    },
  };
}

/** MPEG-1 Layer III frame headers from the start of the file: [{kbps, sampleRate, mono}]. */
async function frames(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer()), out = [];
  const rates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], hz = [44100, 48000, 32000];
  for (let at = 0; at + 4 <= bytes.length;) {
    assert.equal(bytes[at], 0xff, `no frame sync at ${at}`);
    assert.equal(bytes[at + 1] & 0xfe, 0xfa, 'not MPEG-1 Layer III');
    const kbps = rates[bytes[at + 2] >> 4], sampleRate = hz[(bytes[at + 2] >> 2) & 3], padding = (bytes[at + 2] >> 1) & 1;
    out.push({kbps, sampleRate, mono: (bytes[at + 3] >> 6) === 3});
    at += Math.floor(144000 * kbps / sampleRate) + padding;
  }
  return out;
}

const tone = (seconds, rate, hz) => Float32Array.from({length: Math.round(seconds * rate)}, (_, i) => 0.4 * Math.sin(2 * Math.PI * hz * i / rate));

test('stereo PCM becomes constant-bitrate MP3 of the right length', async () => {
  const left = tone(3, 44100, 440), right = tone(3, 44100, 660);
  const {result, progress} = await worker().run({kbps: 192, channels: [left, right], sampleRate: 44100});
  assert.equal(result.type, 'done', result.message);
  assert.equal(result.blob.type, 'audio/mpeg');
  const found = await frames(result.blob);
  assert.ok(found.every(f => f.kbps === 192 && f.sampleRate === 44100 && !f.mono));
  // One frame is 1152 samples; the encoder adds its delay and padding at both ends.
  assert.ok(found.length >= Math.ceil(left.length / 1152) && found.length <= Math.ceil(left.length / 1152) + 3, `${found.length} frames`);
  assert.ok(progress.every(p => p.value > 0 && p.value <= 1));
});

test('a 16-bit WAV is read piece by piece, mono stays mono', async () => {
  const wav = new Blob([encodeWav([tone(2.5, 48000, 300)], 48000)], {type: 'audio/wav'});
  const {result} = await worker().run({kbps: 320, wav});
  assert.equal(result.type, 'done', result.message);
  const found = await frames(result.blob);
  assert.ok(found.length > 100 && found.every(f => f.kbps === 320 && f.sampleRate === 48000 && f.mono));
});

test('unsupported WAV is refused with a message, not a broken file', async () => {
  const bytes = new Uint8Array(encodeWav([tone(0.5, 44100, 300)], 44100));
  new DataView(bytes.buffer).setUint16(34, 24, true);
  const {result} = await worker().run({kbps: 192, wav: new Blob([bytes])});
  assert.equal(result.type, 'error');
  assert.match(result.message, /16 位/);
});
