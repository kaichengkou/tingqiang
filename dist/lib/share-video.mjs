// 发给老师听: one take as a short portrait MP4 that WeChat, 朋友圈 and 抖音 play. The original singer's curve is drawn
// in red, and the take's in blue fills in as the take is heard, so a teacher sees at a glance where it went off.
// Everything happens on the device: frames are drawn on a canvas, WebCodecs encodes them (H.264 Baseline and AAC-LC),
// and lib/mp4-writer.mjs puts them in an MP4.
import {writeMp4} from './mp4-writer.mjs';

export const WIDTH = 720, HEIGHT = 1280, FPS = 25;
const VIDEO = {codec: 'avc1.42001f', width: WIDTH, height: HEIGHT, bitrate: 1_500_000, framerate: FPS, avc: {format: 'avc'}};
const COLOURS = {paper: '#f5f3ed', card: '#fffefa', ink: '#28352e', muted: '#7d8873', line: '#e1e5d6', red: '#a34031', blue: '#397e96'};
const SERIF = "'Songti SC','Noto Serif CJK SC','Source Han Serif SC','SimSun',serif", SANS = "'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif";

/** Whether this device can make the video: {ok, reason}. */
export async function videoSupport(sampleRate = 44100) {
  if (!globalThis.VideoEncoder || !globalThis.AudioEncoder || !globalThis.VideoFrame) return {ok: false, reason: '这个设备的浏览器内核太旧，做不了视频。'};
  try {
    const [video, audio] = await Promise.all([VideoEncoder.isConfigSupported(VIDEO), AudioEncoder.isConfigSupported({codec: 'mp4a.40.2', sampleRate, numberOfChannels: 2, bitrate: 128000})]);
    if (!video.supported) return {ok: false, reason: '这个设备不能编码 H.264 视频。'};
    if (!audio.supported) return {ok: false, reason: '这个设备不能编码 AAC 声音。'};
    return {ok: true};
  } catch (error) { return {ok: false, reason: error.message}; }
}

/** Lines with breaks where the voice stops, as [[{t, midi}...], ...]. */
function runs(points) {
  const out = [];
  let run = null;
  for (const p of points) {
    if (p.midi === null || !Number.isFinite(p.midi)) { run = null; continue; }
    if (!run || p.t - run.at(-1).t > 0.15) out.push(run = []);
    run.push(p);
  }
  return out;
}
function fitText(context, text, width) {
  if (context.measureText(text).width <= width) return text;
  let out = [...text];
  while (out.length > 1 && context.measureText(`${out.join('')}…`).width > width) out.pop();
  return `${out.join('')}…`;
}
function wrap(context, text, width, lines) {
  const out = [];
  let row = '';
  for (const char of text) {
    if (context.measureText(row + char).width > width && row) { out.push(row); row = ''; if (out.length === lines) break; }
    row += char;
  }
  if (out.length < lines && row) out.push(row);
  if (out.join('').length < text.length) out[out.length - 1] = fitText(context, `${out.at(-1)}…`, width);
  return out;
}

/** Draws the frame at time t (seconds into the take). */
export function drawFrame(context, {title, lyric, duration, reference, sung, date}, t) {
  context.fillStyle = COLOURS.paper; context.fillRect(0, 0, WIDTH, HEIGHT);
  // The app's mark: a red tile with a white curve, then its name.
  context.fillStyle = COLOURS.red; context.beginPath(); context.roundRect(48, 56, 72, 72, 18); context.fill();
  context.strokeStyle = '#fffaf0'; context.lineWidth = 4; context.lineCap = 'round'; context.beginPath();
  context.moveTo(62, 98); context.bezierCurveTo(78, 98, 76, 74, 86, 74); context.bezierCurveTo(96, 74, 94, 108, 104, 108); context.bezierCurveTo(110, 108, 112, 94, 112, 94); context.stroke();
  context.fillStyle = COLOURS.ink; context.font = `600 40px ${SERIF}`; context.textBaseline = 'middle'; context.fillText('听腔', 136, 94);
  context.fillStyle = COLOURS.muted; context.font = `26px ${SANS}`; context.textAlign = 'right'; context.fillText('练唱对照', WIDTH - 48, 94); context.textAlign = 'left';
  context.textAlign = 'center'; context.fillStyle = COLOURS.ink; context.font = `500 40px ${SERIF}`;
  // A file name often carries its length or source in brackets: 「三家店（01分52秒）」 reads better as 「三家店」.
  const name = String(title || '').replace(/（[^）]*）|\([^)]*\)|【[^】]*】/g, '').trim() || title;
  context.fillText(fitText(context, `《${name}》`, WIDTH - 96), WIDTH / 2, 214);
  context.font = `600 52px ${SERIF}`;
  wrap(context, lyric || '', WIDTH - 96, 2).forEach((row, i, rows) => context.fillText(row, WIDTH / 2, 300 + (i - (rows.length - 1) / 2) * 66));
  // The chart.
  const box = {left: 40, top: 400, width: WIDTH - 80, height: 560};
  context.fillStyle = COLOURS.card; context.strokeStyle = COLOURS.line; context.lineWidth = 2;
  context.beginPath(); context.roundRect(box.left, box.top, box.width, box.height, 22); context.fill(); context.stroke();
  const all = [...reference, ...sung].map(p => p.midi).filter(Number.isFinite).sort((a, b) => a - b);
  let low = all.length ? all[Math.floor(all.length * 0.03)] - 2 : 48, high = all.length ? all[Math.floor(all.length * 0.97)] + 2 : 72;
  if (high - low < 10) { const middle = (high + low) / 2; low = middle - 5; high = middle + 5; }
  const x = s => box.left + 30 + s / Math.max(0.1, duration) * (box.width - 60);
  const y = midi => box.top + 30 + (1 - (midi - low) / (high - low)) * (box.height - 60);
  context.strokeStyle = '#eef1e7'; context.lineWidth = 2;
  for (let m = Math.ceil(low); m <= high; m += 2) { context.beginPath(); context.moveTo(box.left + 20, y(m)); context.lineTo(box.left + box.width - 20, y(m)); context.stroke(); }
  const stroke = (lines, colour, width, until = Infinity) => {
    context.strokeStyle = colour; context.lineWidth = width; context.lineJoin = 'round'; context.lineCap = 'round';
    for (const run of lines) {
      if (run[0].t > until) break;
      context.beginPath(); context.moveTo(x(run[0].t), y(run[0].midi));
      for (const p of run) { if (p.t > until) break; context.lineTo(x(p.t), y(p.midi)); }
      context.stroke();
    }
  };
  stroke(reference, COLOURS.red, 6);
  stroke(sung, COLOURS.blue, 7, t);
  context.fillStyle = '#28352e40'; context.fillRect(x(Math.min(t, duration)) - 1.5, box.top + 16, 3, box.height - 32);
  // Legend and footer.
  context.textAlign = 'left'; context.font = `30px ${SANS}`;
  for (const [colour, label, left] of [[COLOURS.red, '原唱', 150], [COLOURS.blue, '我唱的', 400]]) {
    context.fillStyle = colour; context.fillRect(left, 1032, 60, 8); context.fillStyle = COLOURS.ink; context.fillText(label, left + 76, 1037);
  }
  context.textAlign = 'center'; context.fillStyle = COLOURS.muted; context.font = `24px ${SANS}`;
  context.fillText(fitText(context, `${date} · 听腔 · 京剧唱腔练习`, WIDTH - 80), WIDTH / 2, 1200);
  context.textAlign = 'left';
}

/**
 * The take as an MP4 Blob. scene: {title, lyric, duration, reference, sung, date} (curves as [{t, midi}] in take
 * time); sound: {channels: [left, right], sampleRate}. onProgress gets 0–1; aborting the signal stops it.
 */
export async function makeVideo(scene, sound, {onProgress = () => {}, signal} = {}) {
  const canvas = globalThis.OffscreenCanvas ? new OffscreenCanvas(WIDTH, HEIGHT) : Object.assign(document.createElement('canvas'), {width: WIDTH, height: HEIGHT});
  const context = canvas.getContext('2d'), data = {...scene, reference: runs(scene.reference), sung: runs(scene.sung)};
  const video = [], audio = [];
  let videoDescription = null, audioDescription = null, failure = null;
  const fail = error => { failure ||= error; };
  const check = () => { if (signal?.aborted) throw new DOMException('已取消', 'AbortError'); if (failure) throw failure; };
  const encoder = new VideoEncoder({
    output(chunk, meta) {
      if (meta?.decoderConfig?.description) videoDescription = new Uint8Array(meta.decoderConfig.description);
      const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); video.push({data: bytes, key: chunk.type === 'key'});
    },
    error: fail,
  });
  encoder.configure(VIDEO);
  const frames = Math.max(1, Math.ceil(scene.duration * FPS));
  try {
    for (let i = 0; i < frames; i++) {
      check();
      drawFrame(context, data, i / FPS);
      const frame = new VideoFrame(canvas, {timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS)});
      encoder.encode(frame, {keyFrame: i % (FPS * 2) === 0}); frame.close();
      // Keep the encoder's queue short, so memory stays flat on a phone.
      while (encoder.encodeQueueSize > 4) await new Promise(resolve => setTimeout(resolve, 5));
      if (i % 10 === 0) onProgress(0.85 * i / frames);
    }
    await encoder.flush();
  } finally { if (encoder.state !== 'closed') encoder.close(); }
  check();
  const {channels, sampleRate} = sound, length = Math.min(channels[0].length, Math.round(scene.duration * sampleRate));
  const audioEncoder = new AudioEncoder({
    output(chunk, meta) {
      if (meta?.decoderConfig?.description) audioDescription = new Uint8Array(meta.decoderConfig.description);
      const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); audio.push({data: bytes});
    },
    error: fail,
  });
  audioEncoder.configure({codec: 'mp4a.40.2', sampleRate, numberOfChannels: 2, bitrate: 128000});
  try {
    for (let at = 0; at < length; at += 4096) {
      check();
      const count = Math.min(4096, length - at), planar = new Float32Array(count * 2);
      planar.set(channels[0].subarray(at, at + count), 0); planar.set((channels[1] || channels[0]).subarray(at, at + count), count);
      const piece = new AudioData({format: 'f32-planar', sampleRate, numberOfFrames: count, numberOfChannels: 2, timestamp: Math.round(at * 1e6 / sampleRate), data: planar});
      audioEncoder.encode(piece); piece.close();
    }
    await audioEncoder.flush();
  } finally { if (audioEncoder.state !== 'closed') audioEncoder.close(); }
  check(); onProgress(0.95);
  if (!videoDescription) throw new Error('视频编码器没有给出格式信息。');
  return writeMp4({video: {width: WIDTH, height: HEIGHT, fps: FPS, description: videoDescription, chunks: video}, audio: {sampleRate, channels: 2, description: audioDescription, chunks: audio}});
}
