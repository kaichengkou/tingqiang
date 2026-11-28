// Saved stems and takes shrink to MP3 in the background and still line up with the original to the sample
// (dist/lib/storage-compact.mjs). Runs headless Chrome over the DevTools Protocol, so Playwright is not needed:
//   node tests/storage-compact.mjs <recording.mp3> <stem.wav> <take.wav>
// stem.wav: 16-bit stereo 44.1 kHz, as long as the recording; take.wav: 16-bit mono 48 kHz, a few seconds or more.
// With ffmpeg: ffmpeg -i rec.mp3 -ac 2 -ar 44100 -c:a pcm_s16le stem.wav; ffmpeg -i rec.mp3 -ss 20 -t 25 -ac 1 -ar 48000 -c:a pcm_s16le take.wav
import assert from 'node:assert/strict';
import {statSync} from 'node:fs';
import {launchChrome, serveDist, skipGuide} from './cdp.mjs';

const [recording, stem, take] = process.argv.slice(2);
if (!take) throw new Error('usage: node tests/storage-compact.mjs recording.mp3 stem.wav take.wav');
const server = await serveDist({extra: {'/__test/stem.wav': stem, '/__test/take.wav': take}});
const chrome = await launchChrome();
const storedAssets = `
  const db = await new Promise((resolve, reject) => { const r = indexedDB.open('tingqiang-practice-v1'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const all = await new Promise((resolve, reject) => { const r = db.transaction('assets').objectStore('assets').getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  db.close();`;
// Best lag (in samples) of the stored file against the reference, at three places, by normalised cross-correlation.
const alignment = (kind, reference, rate) => `${storedAssets}
  const blob = all.find(a => a.kind === ${JSON.stringify(kind)} || a.kind.startsWith(${JSON.stringify(kind)})).blob;
  const decode = async data => (await new OfflineAudioContext(1, 1, ${rate}).decodeAudioData(data)).getChannelData(0);
  const [stored, ref] = [await decode(await blob.arrayBuffer()), await decode(await (await fetch(${JSON.stringify(reference)})).arrayBuffer())];
  const out = [];
  for (const at of [0.2, 0.5, 0.8].map(f => Math.floor(ref.length * f))) {
    let best = -2, bestLag = 0;
    for (let lag = -60; lag <= 60; lag++) {
      let xy = 0, xx = 0, yy = 0;
      for (let i = at; i < at + 4096; i++) { const x = ref[i], y = stored[i + lag] || 0; xy += x * y; xx += x * x; yy += y * y; }
      const r = xy / Math.sqrt(xx * yy || 1); if (r > best) { best = r; bestLag = lag; }
    }
    out.push({lag: bestLag, r: Math.round(best * 1000) / 1000});
  }
  return {type: blob.type, size: blob.size, out};`;
try {
  const page = await chrome.newPage();
  await page.send('Page.addScriptToEvaluateOnNewDocument', {source: skipGuide});
  await page.send('Page.setInterceptFileChooserDialog', {enabled: true});
  await page.goto(server.url);

  // The decoder delay that storage-compact cancels, measured on this browser.
  const delay = await page.evaluate(`
    const {encodeMp3} = await import('./lib/audio-export.mjs');
    const rate = 44100, n = rate * 3, at = 50000, channel = new Float32Array(n);
    for (let i = -32; i <= 32; i++) channel[at + i] = 0.8 * Math.cos(Math.PI * i / 64) ** 2 * Math.cos(2 * Math.PI * 2000 * i / rate);
    const data = (await new OfflineAudioContext(1, 1, rate).decodeAudioData(await (await encodeMp3({channels: [channel], sampleRate: rate}, 128)).arrayBuffer())).getChannelData(0);
    let e = 0, w = 0; for (let i = at - 400; i < at + 2600; i++) { const v = (data[i] || 0) ** 2; e += v; w += v * i; }
    return Math.round(w / e - at);`);
  const {MP3_DELAY} = await import('../dist/lib/storage-compact.mjs').catch(() => ({MP3_DELAY: 1105}));
  assert.equal(delay, MP3_DELAY, 'decoder delay changed');

  // Through the app: a recording, WAV stems and a WAV take.
  await page.setFiles('#audio-input', [recording]);
  await page.until(`document.getElementById('analysis-status')?.textContent.includes('分析完成')`, 240000, 'analysis');
  for (const kind of ['vocals', 'accompaniment']) {
    await page.evaluate(`document.getElementById('import-${kind}').click();`);
    await page.setFiles('#stem-input', [stem]);
    await page.until(`document.querySelector('.toast')?.textContent.includes('已导入')`, 30000, `${kind} imported`);
    await page.evaluate(`document.querySelector('.toast').textContent = '';`);
  }
  await page.setFiles('#take-input', [take]);
  await page.until(`document.getElementById('take-status').textContent.includes('录音已保存')`, 120000, 'take saved');
  const started = Date.now();
  await page.until(`(async () => { ${storedAssets} return all.filter(a => a.kind !== 'original').every(a => a.blob.type === 'audio/mpeg') && all.length >= 4; })()`, 300000, 'compaction');
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const sizes = await page.evaluate(`${storedAssets} return all.map(a => [a.kind.replace(/:.*/, ''), a.blob.type, a.blob.size]);`);
  const vocals = await page.evaluate(alignment('vocals', '/__test/stem.wav', 44100));
  const takeResult = await page.evaluate(alignment('take:', '/__test/take.wav', 48000));
  for (const result of [vocals, takeResult]) for (const {lag, r} of result.out) { assert.equal(lag, 0, JSON.stringify(result)); assert.ok(r > 0.98, JSON.stringify(result)); }

  // The practice comes back with the MP3 stems and plays them.
  await page.goto(server.url);
  await page.until(`document.getElementById('project-save-status').textContent.includes('已保存')`, 60000, 'restored');
  await page.evaluate(`document.querySelector('[data-mode="vocals"], #mode-vocals')?.click();`);
  assert.deepEqual(chrome.errors, []);
  console.log(JSON.stringify({delay, seconds, wav: {stem: statSync(stem).size, take: statSync(take).size}, sizes, vocals: vocals.out, take: takeResult.out}, null, 1));
  console.log('storage-compact: ok');
} finally { await chrome.close(); server.close(); }
