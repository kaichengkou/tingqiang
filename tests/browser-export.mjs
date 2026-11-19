// v0.9 in Chrome: the first-run guide, saving tracks (导出), a video's sound, and the touch gestures on the curve.
// Needs ffmpeg and ffprobe on PATH and the page served: python scripts/serve.py 8000
import {chromium} from './harness.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const url = process.env.TINGQIANG_TEST_URL || 'http://127.0.0.1:8000/';
const output = process.env.TINGQIANG_TEST_OUTPUT || await mkdtemp(join(tmpdir(), 'tingqiang-export-'));
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const probe = file => {
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,sample_rate,channels,bit_rate:format=duration', '-of', 'json', file], {encoding: 'utf8'}));
  return {...info.streams[0], duration: Number(info.format.duration), streams: info.streams.length};
};

// A video whose sound is copied out (AAC in MP4), one that has to be decoded (Opus in WebM) and one with no sound.
const picture = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=6'], sound = ['-f', 'lavfi', '-i', 'sine=frequency=330:duration=6', '-ac', '2'];
const mp4 = join(output, '示范视频.mp4'), webm = join(output, '网页视频.webm'), silent = join(output, '无声视频.mp4');
ffmpeg(...picture, ...sound, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', mp4);
ffmpeg(...picture, ...sound, '-c:v', 'libvpx-vp9', '-b:v', '200k', '-c:a', 'libopus', webm);
ffmpeg(...picture, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', silent);

const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio']});
const errors = [];
const watch = page => page.on('pageerror', error => errors.push(error.message));
const status = page => page.locator('#analysis-status').textContent();
async function save(page, click) {
  const [download] = await Promise.all([page.waitForEvent('download', {timeout: 120000}), click()]);
  const path = join(output, download.suggestedFilename());
  await download.saveAs(path);
  return {name: download.suggestedFilename(), path, ...probe(path)};
}
try {
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}, acceptDownloads: true}); watch(page);

  // The guide: on a first run, four steps, then never again by itself.
  await page.goto(`${url}#guide`);
  await page.waitForFunction(() => document.getElementById('guide-dialog').open);
  assert.equal(await page.locator('#guide-step').textContent(), '1 / 4');
  assert.match(await page.locator('#guide-text').textContent(), /视频/);
  for (let i = 0; i < 3; i++) await page.locator('#guide-next').click();
  assert.equal(await page.locator('#guide-next').textContent(), '开始使用');
  assert.equal(await page.locator('#guide-demo').isVisible(), true);
  await page.screenshot({path: join(output, 'guide-last-step.png')});
  await page.locator('#guide-next').click();
  assert.equal(await page.evaluate(() => [document.getElementById('guide-dialog').open, localStorage.getItem('tingqiang-guide')].join()), 'false,1');
  await page.goto(url); await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => document.getElementById('guide-dialog').open), false, 'the guide came back');

  // 导出: the demo's accompaniment as MP3 (decoded from its 12 kHz WAV and encoded), its voice as WAV (handed over as it is).
  await page.locator('#demo-button').click();
  await page.waitForFunction(() => document.getElementById('analysis-status').textContent.includes('分析完成'));
  await page.locator('#export-button').click();
  await page.locator('#export-format').selectOption('mp3-192');
  const mp3 = await save(page, () => page.locator('[data-export="accompaniment"]').click());
  assert.equal(mp3.name, '合成转腔练习-伴奏.mp3');
  assert.equal(mp3.codec_name, 'mp3'); assert.equal(mp3.sample_rate, '44100');
  assert.ok(Math.abs(mp3.duration - 24) < 0.2, `MP3 lasts ${mp3.duration} s`);
  assert.ok(Math.abs(Number(mp3.bit_rate) - 192000) < 2000, `bit rate ${mp3.bit_rate}`);
  await page.waitForFunction(() => !document.querySelector('[data-export="vocals"]').disabled);
  await page.locator('#export-format').selectOption('wav');
  const wav = await save(page, () => page.locator('[data-export="vocals"]').click());
  assert.equal(wav.name, '合成转腔练习-人声.wav');
  assert.equal(wav.codec_name, 'pcm_s16le'); assert.equal(wav.sample_rate, '12000');
  await page.locator('#export-dialog .close-dialog').click();
  assert.equal(await page.evaluate(() => localStorage.getItem('tingqiang-export-format')), 'wav');
  await page.locator('#export-format').evaluate(select => { select.value = 'mp3-192'; select.dispatchEvent(new Event('change', {bubbles: true})); });

  // A video's sound: copied out of an MP4 without decoding, then kept as MP3 with 「存成 MP3」.
  const started = Date.now();
  await page.locator('#audio-input').setInputFiles(mp4);
  await page.waitForFunction(() => document.getElementById('analysis-status').textContent.includes('已从视频中提取声音') || document.getElementById('analysis-status').textContent.includes('唱腔'));
  const extractMs = Date.now() - started;
  assert.equal(await page.locator('#filename').textContent(), '示范视频');
  assert.match(await page.locator('#filemeta').textContent(), /从视频提取/);
  assert.equal(await page.locator('#save-sound').isVisible(), true);
  const kept = await save(page, () => page.locator('#save-sound').click());
  assert.equal(kept.name, '示范视频.mp3'); assert.equal(kept.codec_name, 'mp3'); assert.equal(kept.streams, 1);
  assert.ok(Math.abs(kept.duration - 6) < 0.2, `video sound lasts ${kept.duration} s`);
  await page.locator('#export-dialog .close-dialog').click();
  await page.waitForFunction(() => document.getElementById('analysis-status').textContent.includes('分析完成'), null, {timeout: 120000});

  // A take sung on video goes in the same way.
  await page.locator('#take-input').setInputFiles(mp4);
  await page.waitForFunction(() => /录音已保存/.test(document.getElementById('take-status').textContent), null, {timeout: 120000});

  // WebM cannot be copied out, so it is decoded and saved as MP3 inside the app; exporting it as MP3 hands that over.
  await page.locator('#audio-input').setInputFiles(webm);
  await page.waitForFunction(() => document.getElementById('filename').textContent === '网页视频', null, {timeout: 120000});
  assert.match(await page.locator('#filemeta').textContent(), /从视频提取/);
  await page.locator('#export-button').click();
  const webmSound = await save(page, () => page.locator('[data-export="original"]').click());
  assert.equal(webmSound.name, '网页视频-原声.mp3'); assert.equal(webmSound.codec_name, 'mp3');
  assert.ok(Math.abs(webmSound.duration - 6) < 0.3, `webm sound lasts ${webmSound.duration} s`);
  await page.locator('#export-dialog .close-dialog').click();

  // A video without sound says so, and the current practice stays.
  await page.locator('#audio-input').setInputFiles(silent);
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('没有声音'));
  assert.equal(await page.locator('#filename').textContent(), '网页视频');

  // The overview follows the mouse while it is held down.
  const overview = await page.locator('#overview').boundingBox();
  await page.mouse.move(overview.x + overview.width * 0.1, overview.y + overview.height / 2); await page.mouse.down();
  await page.mouse.move(overview.x + overview.width * 0.6, overview.y + overview.height / 2, {steps: 6});
  const scrubbed = await page.evaluate(() => document.getElementById('audio').currentTime / document.getElementById('audio').duration);
  await page.mouse.up();
  assert.ok(Math.abs(scrubbed - 0.6) < 0.05, `scrubbed to ${scrubbed}`);

  // Two fingers on the curve change the time window; one finger still taps to seek.
  const phone = await browser.newContext({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, deviceScaleFactor: 2});
  const mobile = await phone.newPage(); watch(mobile);
  await mobile.goto(url);
  await mobile.locator('#demo-button').tap();
  await mobile.waitForFunction(() => document.getElementById('analysis-status').textContent.includes('分析完成'));
  await mobile.locator('#chart-wrap').scrollIntoViewIfNeeded();
  const chart = await mobile.locator('#pitch-chart').boundingBox(), cdp = await phone.newCDPSession(mobile);
  const cx = chart.x + chart.width / 2, cy = chart.y + chart.height / 2;
  async function pinch(from, to) {
    const points = d => [{x: cx - d, y: cy, id: 1}, {x: cx + d, y: cy, id: 2}];
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: points(from)});
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: points(from + (to - from) * i / 8)});
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
  }
  assert.equal(await mobile.locator('#zoom').inputValue(), '8');
  await pinch(40, 110);
  assert.equal(await mobile.locator('#zoom').inputValue(), '4', 'spreading should show fewer seconds');
  await pinch(120, 40);
  assert.equal(await mobile.locator('#zoom').inputValue(), '16', 'pinching should show more seconds');
  assert.equal(await mobile.evaluate(() => document.getElementById('loop-button').getAttribute('aria-pressed')), 'false', 'a pinch must not leave a selection');
  await mobile.screenshot({path: join(output, 'phone-after-pinch.png'), fullPage: true});
  // The toast clears the floating play bar.
  await mobile.locator('#export-button').tap();
  const [toastBottom, dockTop] = await mobile.evaluate(() => { const t = document.getElementById('toast'); t.textContent = '测试'; t.hidden = false; return [t.getBoundingClientRect().bottom, document.querySelector('.transport').getBoundingClientRect().top]; });
  assert.ok(toastBottom <= dockTop, `toast ${toastBottom} overlaps the play bar at ${dockTop}`);
  await mobile.screenshot({path: join(output, 'phone-export.png')});

  assert.deepEqual(errors, []);
  console.log(`Export, video and touch passed (MP4 sound ready in ${extractMs} ms). Files in ${output}`);
} finally { await browser.close(); }
