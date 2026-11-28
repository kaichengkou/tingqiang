// 分享, end to end in headless Chrome over the DevTools Protocol (tests/cdp.mjs), no Playwright:
//   node tests/share.mjs <recording.mp3> <take.wav> [out-folder]
// A take is imported at 20 s, made into a comparison video (checked with ffprobe; one frame is written out as PNG
// to look at), the practice is shared as a package without stems, and the QR code is shown.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchChrome, serveDist, skipGuide} from './cdp.mjs';

const [recording, take, out = mkdtempSync(join(tmpdir(), 'tingqiang-share-'))] = process.argv.slice(2);
if (!take) throw new Error('usage: node tests/share.mjs recording.mp3 take.wav [out-folder]');
const server = await serveDist(), chrome = await launchChrome(), results = {};
async function saved(page, click) {
  const begin = chrome.client.waitFor(m => m.method === 'Browser.downloadWillBegin', 300000);
  await page.evaluate(click);
  const {params: {guid, suggestedFilename}} = await begin;
  await chrome.client.waitFor(m => m.method === 'Browser.downloadProgress' && m.params.guid === guid && m.params.state === 'completed', 300000);
  const path = join(out, suggestedFilename); renameSync(join(out, guid), path);
  return path;
}
try {
  const page = await chrome.newPage();
  await page.send('Page.addScriptToEvaluateOnNewDocument', {source: skipGuide});
  await page.send('Page.setInterceptFileChooserDialog', {enabled: true});
  await page.send('Page.bringToFront');
  await chrome.client.send('Browser.setDownloadBehavior', {behavior: 'allowAndName', downloadPath: out, eventsEnabled: true});
  await page.goto(server.url);
  await page.setFiles('#audio-input', [recording]);
  await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成')`, 180000, 'analysis');
  // Nothing to make a video of yet.
  await page.evaluate(`document.getElementById('share-button').click();`);
  assert.equal(await page.evaluate(`return document.getElementById('share-video').disabled;`), true);
  await page.evaluate(`document.getElementById('share-dialog').close();`);

  // A take placed at 20 s (A point), as if sung along with that line.
  await page.evaluate(`const a = document.getElementById('audio'); const s = new Promise(r => { a.addEventListener('seeked', r, {once: true}); setTimeout(r, 5000); }); a.currentTime = 20; await s;`);
  await page.until(`document.getElementById('current-time').textContent === '00:20'`, 10000, 'playhead at 20 s');
  await page.evaluate(`document.getElementById('set-a').click();`);
  await page.setFiles('#take-input', [take]);
  await page.until(`document.getElementById('take-status').textContent.includes('录音已保存')`, 120000, 'take analysed');

  await page.evaluate(`document.getElementById('share-button').click();`);
  results.note = await page.evaluate(`return document.getElementById('share-video-note').textContent;`);
  await page.evaluate(`document.getElementById('share-video').click();`);
  await page.until(`!document.getElementById('share-video-options').hidden || document.getElementById('share-video').disabled`, 10000, 'video options');
  assert.equal(await page.evaluate(`return document.getElementById('share-video-options').hidden;`), false, results.note);
  const started = Date.now();
  const video = await saved(page, `document.getElementById('share-backing').checked = true; document.getElementById('share-video-run').click();`);
  results.videoSeconds = (Date.now() - started) / 1000;
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,profile,width,height,r_frame_rate,sample_rate,channels,nb_frames,duration:format=duration,size', '-of', 'json', video], {encoding: 'utf8'}));
  results.video = {file: video, ...probe};
  const [v, a] = probe.streams;
  assert.equal(v.codec_name, 'h264'); assert.equal(v.width, 720); assert.equal(v.height, 1280);
  assert.equal(a.codec_name, 'aac'); assert.equal(Number(a.sample_rate), 44100);
  assert.ok(Math.abs(Number(probe.format.duration) - 25) < 0.5, probe.format.duration);
  // Every frame decodes; one is kept to look at.
  execFileSync('ffmpeg', ['-v', 'error', '-i', video, '-f', 'null', '-']);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '15', '-i', video, '-frames:v', '1', join(out, 'frame-15s.png')]);

  // A package for a friend: the take and lyrics, no stems.
  await page.evaluate(`document.getElementById('share-button').click();`);
  const pack = await saved(page, `document.getElementById('share-package').click();`);
  const bytes = readFileSync(pack), length = bytes.readUInt32LE(8), manifest = JSON.parse(bytes.subarray(12, 12 + length).toString());
  results.package = {file: pack, bytes: bytes.length, assets: manifest.assets.map(a => a.kind.replace(/:.*/, ''))};
  assert.equal(bytes.subarray(0, 8).toString(), 'TQPRJ01\n');
  assert.ok(!results.package.assets.includes('vocals') && results.package.assets.includes('take'));

  // The QR code.
  await page.evaluate(`document.getElementById('share-button').click(); document.getElementById('share-app').click();`);
  // Drawn as it is shown: about half the modules dark. The page's icon rule once gave every module a thick stroke,
  // which turned the code into a black square.
  results.qr = await page.evaluate(`const svg = document.querySelector('#share-qr-code svg'), box = svg.getBoundingClientRect();
    const image = new Image(); image.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(svg)); await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 200; const c = canvas.getContext('2d'); c.drawImage(image, 0, 0, 200, 200);
    const pixels = c.getImageData(30, 30, 140, 140).data; let dark = 0; for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 128) dark++;
    return {stroke: getComputedStyle(svg.querySelector('path')).stroke, width: Math.round(box.width), dark: Math.round(dark / (pixels.length / 4) * 100), url: document.getElementById('share-qr-url').textContent};`);
  assert.equal(results.qr.stroke, 'none');
  assert.ok(results.qr.dark > 30 && results.qr.dark < 70, JSON.stringify(results.qr));
  assert.deepEqual(chrome.errors, []);
  console.log(JSON.stringify(results, null, 1));
  console.log('share: ok');
} finally { await chrome.close(); server.close(); }
