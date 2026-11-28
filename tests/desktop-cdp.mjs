// The Windows client, driven over the DevTools Protocol (tests/cdp.mjs), so Playwright is not needed:
//   node tests/desktop-cdp.mjs <recording.mp3> <its.lrc> <take.wav>
// Starts the client through scripts/build-desktop.mjs with a throwaway profile, muted and without taking focus, opens the
// recording from the command line as 「打开方式」 would, then checks what v0.10 added in the client: 减弱伴奏 with the
// bundled model followed by 自动分句 on the separated voice (measured against the LRC), the stems compressed in the
// background, 一键备份, the licence page, and a comparison video made with the client's own encoders.
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, renameSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {connect, pageOf, sleep} from './cdp.mjs';

const [recording, lrcFile, take] = process.argv.slice(2);
if (!take) throw new Error('usage: node tests/desktop-cdp.mjs recording.mp3 recording.lrc take.wav');
const parse = text => text.split(/\r?\n/).map(line => line.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.+)$/)).filter(Boolean).map(m => ({t: Number(m[1]) * 60 + Number(m[2]), text: m[3].replace(/<[^>]*>/g, '').trim()})).filter(l => l.text);
const truth = parse(readFileSync(lrcFile, 'utf8'));
const profile = mkdtempSync(join(tmpdir(), 'tingqiang-client-')), downloads = mkdtempSync(join(tmpdir(), 'tingqiang-client-dl-')), port = 9400 + Math.floor(Math.random() * 400);
const child = spawn(process.execPath, ['scripts/build-desktop.mjs', 'run', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--mute-audio', recording],
  {env: {...process.env, TINGQIANG_BACKGROUND: '1'}, stdio: 'ignore'});
const results = {};
try {
  let target;
  for (let i = 0; i < 1200 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page' && t.url.startsWith('tingqiang:')); } catch {}
    if (!target) await sleep(250);
  }
  assert.ok(target, 'client page not found');
  const browser = await connect((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
  await browser.send('Browser.setDownloadBehavior', {behavior: 'allowAndName', downloadPath: downloads, eventsEnabled: true});
  const client = await connect(target.webSocketDebuggerUrl), page = pageOf(client), errors = [];
  await page.send('Runtime.enable'); await page.send('Page.enable');
  client.on(m => { if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  await page.send('Page.setInterceptFileChooserDialog', {enabled: true});
  const saved = async click => {
    const begin = browser.waitFor(m => m.method === 'Browser.downloadWillBegin', 300000);
    await page.evaluate(click);
    const {params: {guid, suggestedFilename}} = await begin;
    await browser.waitFor(m => m.method === 'Browser.downloadProgress' && m.params.guid === guid && m.params.state === 'completed', 300000);
    const path = join(downloads, `${Date.now()}-${suggestedFilename}`); renameSync(join(downloads, guid), path);
    return path;
  };
  results.shell = await page.evaluate(`return document.documentElement.className;`);
  await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成')`, 240000, 'analysis of the opened recording');

  // 减弱伴奏 with the model inside the client.
  let started = Date.now();
  await page.evaluate(`document.getElementById('analysis-status').textContent = ''; document.getElementById('browser-separate-button').click();`);
  await page.until(`document.getElementById('curve-source').textContent === '人声分析' && document.getElementById('analysis-status').textContent.includes('分析完成')`, 900000, 'separation and voice analysis');
  results.separationSeconds = Math.round((Date.now() - started) / 1000);

  // 自动分句 on the separated voice, against the LRC.
  await page.evaluate(`document.getElementById('edit-lyrics').click(); const box = document.getElementById('editor-text'); box.value = ${JSON.stringify(truth.map(l => l.text).join('\n'))}; box.dispatchEvent(new Event('input')); document.querySelector('#lyric-editor [data-step="tap"]').click();`);
  assert.equal(await page.evaluate(`return document.getElementById('editor-auto').disabled;`), false, 'auto split offered after separation');
  await page.evaluate(`document.getElementById('editor-auto').click();`);
  const lrc = await saved(`document.getElementById('editor-lrc').click();`);
  const guessed = parse(readFileSync(lrc, 'utf8')), errorsBy = truth.map((line, i) => Math.abs((guessed[i]?.t ?? Infinity) - line.t)).sort((a, b) => a - b);
  results.autoSplitVoice = {median: Math.round(errorsBy[errorsBy.length >> 1] * 100) / 100, within05: errorsBy.filter(e => e <= 0.5).length, within1: errorsBy.filter(e => e <= 1).length, of: truth.length};
  await page.evaluate(`document.getElementById('lyric-editor').close();`);

  // The stems shrink to MP3 once the client is idle.
  started = Date.now();
  const stored = `const db = await new Promise((resolve, reject) => { const r = indexedDB.open('tingqiang-practice-v1'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const all = await new Promise(resolve => { const r = db.transaction('assets').objectStore('assets').getAll(); r.onsuccess = () => resolve(r.result); }); db.close();`;
  await page.until(`(async () => { ${stored} const stems = all.filter(a => a.kind === 'vocals' || a.kind === 'accompaniment'); return stems.length === 2 && stems.every(a => a.blob.type === 'audio/mpeg'); })()`, 240000, 'stems compressed');
  results.compactSeconds = Math.round((Date.now() - started) / 1000);
  results.stored = await page.evaluate(`${stored} return all.map(a => [a.kind, a.blob.type, a.blob.size]);`);

  // The licence page reads its texts from the client's own files.
  await page.evaluate(`document.getElementById('help-button').click(); document.getElementById('open-licenses').click(); document.querySelectorAll('.license-row')[1].click();`);
  await page.until(`document.querySelector('.license-view pre').textContent.includes('Anjok07')`, 10000, 'UVR licence text');
  results.licenseNote = await page.evaluate(`return document.querySelector('#licenses-dialog .app-only').textContent;`);
  await page.evaluate(`document.getElementById('licenses-dialog').close();`);

  // 一键备份, through the client's save path.
  await page.evaluate(`document.getElementById('library-button').click();`);
  await page.until(`!document.getElementById('backup-title').textContent.includes('本机的练习')`, 20000, 'library');
  const backup = await saved(`document.getElementById('backup-all').click();`);
  results.backup = {bytes: readFileSync(backup).length, magic: readFileSync(backup).subarray(0, 8).toString()};
  assert.equal(results.backup.magic, 'TQBAK01\n');
  await page.evaluate(`document.getElementById('library-dialog').close();`);

  // A take and its comparison video, made by the client's encoders.
  await page.evaluate(`const a = document.getElementById('audio'); const s = new Promise(r => { a.addEventListener('seeked', r, {once: true}); setTimeout(r, 5000); }); a.currentTime = 20; await s;`);
  await page.until(`document.getElementById('current-time').textContent === '00:20'`, 10000, 'playhead at 20 s');
  await page.evaluate(`document.getElementById('set-a').click();`);
  await page.setFiles('#take-input', [take]);
  await page.until(`document.getElementById('take-status').textContent.includes('录音已保存')`, 120000, 'take analysed');
  await page.evaluate(`document.getElementById('share-button').click(); document.getElementById('share-video').click();`);
  await page.until(`!document.getElementById('share-video-options').hidden || document.getElementById('share-video').disabled`, 10000, 'video options');
  started = Date.now();
  const video = await saved(`document.getElementById('share-video-run').click();`);
  results.videoSeconds = Math.round((Date.now() - started) / 100) / 10;
  results.video = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,sample_rate:format=duration,size', '-of', 'compact', video], {encoding: 'utf8'}).trim().split(/\r?\n/);
  execFileSync('ffmpeg', ['-v', 'error', '-i', video, '-f', 'null', '-']);
  results.errors = errors;
  console.log(JSON.stringify(results, null, 1));
  assert.deepEqual(errors, []);
  console.log('desktop-cdp: ok');
  client.close(); browser.close();
} finally {
  // The client runs under npx; end the whole tree, then its throwaway profile.
  if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {stdio: 'ignore'});
  await sleep(1500);
  try { rmSync(profile, {recursive: true, force: true}); } catch {}
}
