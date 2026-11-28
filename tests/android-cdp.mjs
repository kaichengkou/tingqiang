// The Android app on the emulator, over adb and the DevTools Protocol (tests/cdp.mjs), no Playwright:
//   node tests/android-cdp.mjs <recording.mp3> <take.wav> <out-folder>
// Expects the debug build installed (node scripts/build-android.mjs install) and the emulator serial in ANDROID_SERIAL
// (default emulator-5584). Files are handed to the page through the DevTools connection, so no file picker is needed.
// Checks: the licence page, a take compressed in the background, a comparison video made by the phone's encoders and
// handed to 发送／保存, 一键备份 the same way, 检查更新 opening the phone's browser, and the QR code read back by the
// phone's own barcode reader when the WebView has one.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {connect, pageOf, sleep} from './cdp.mjs';

const [recording, take, out] = process.argv.slice(2);
if (!out) throw new Error('usage: node tests/android-cdp.mjs recording.mp3 take.wav out-folder');
mkdirSync(out, {recursive: true});
const ADB = process.env.ADB || join(process.env.LOCALAPPDATA, 'tingqiang-build', 'android', 'sdk', 'platform-tools', 'adb.exe');
const serial = process.env.ANDROID_SERIAL || 'emulator-5584';
const adb = (...args) => execFileSync(ADB, args, {env: {...process.env, ANDROID_SERIAL: serial, MSYS_NO_PATHCONV: '1'}, maxBuffer: 1 << 28});
const sh = command => adb('shell', command).toString();
const exportsList = () => sh("run-as com.tingqiang.app sh -c 'ls cache/exports/*/ 2>/dev/null; true'");
const results = {};

sh('am force-stop com.tingqiang.app');
sh('run-as com.tingqiang.app sh -c "rm -rf cache/exports"');
sh('am start -n com.tingqiang.app/.MainActivity');
let pid = '';
for (let i = 0; i < 40 && !pid; i++) { await sleep(500); pid = sh('pidof com.tingqiang.app').trim(); }
assert.ok(pid, 'app did not start');
adb('forward', 'tcp:9667', `localabstract:webview_devtools_remote_${pid}`);
let target;
for (let i = 0; i < 60 && !target; i++) { try { target = (await (await fetch('http://127.0.0.1:9667/json/list')).json()).find(t => t.type === 'page'); } catch {} if (!target) await sleep(500); }
const client = await connect(target.webSocketDebuggerUrl), page = pageOf(client), errors = [];
await page.send('Runtime.enable');
client.on(m => { if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
await page.until(`document.readyState === 'complete' && document.getElementById('play-button')`, 30000, 'page');
await page.evaluate(`localStorage.setItem('tingqiang-guide', '1'); document.getElementById('guide-dialog').open && document.getElementById('guide-dialog').close();`);

/** Puts a file from this computer into one of the page's file inputs, as if picked. */
async function pick(selector, path, name, type) {
  const base64 = readFileSync(path).toString('base64'), size = 3 << 20;
  await page.evaluate(`window.__parts = [];`);
  for (let at = 0; at < base64.length; at += size) await page.evaluate(`window.__parts.push(${JSON.stringify(base64.slice(at, at + size))});`);
  await page.evaluate(`const bytes = Uint8Array.from(atob(window.__parts.join('')), c => c.charCodeAt(0)); window.__parts = null;
    const input = document.querySelector(${JSON.stringify(selector)}), files = new DataTransfer(); files.items.add(new File([bytes], ${JSON.stringify(name)}, {type: ${JSON.stringify(type)}}));
    input.files = files.files; input.dispatchEvent(new Event('change'));`);
}
/** After shell.save, the file sits in the app's exports folder while the phone's sheet asks where it goes. */
async function handedOver(pattern, timeout = 300000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const name = exportsList().split(/\r?\n/).find(line => pattern.test(line));
    if (name) { await sleep(1000); sh('input keyevent 4'); return name.trim(); }
    await sleep(1000);
  }
  throw new Error(`nothing like ${pattern} was handed over`);
}
// adb garbles non-ASCII in commands, so files are fetched by an ASCII pattern (the exports folder starts empty).
const pull = (glob, to) => { writeFileSync(to, adb('exec-out', `run-as com.tingqiang.app sh -c "cat cache/exports/*/${glob}"`)); return to; };

await pick('#audio-input', recording, '三家店.mp3', 'audio/mpeg');
await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成')`, 600000, 'analysis');

// Licences come from the APK's own assets.
await page.evaluate(`document.getElementById('help-button').click(); document.getElementById('open-licenses').click(); document.querySelectorAll('.license-row')[1].click();`);
await page.until(`document.querySelector('.license-view pre').textContent.includes('Anjok07')`, 10000, 'UVR licence');
results.licenseNote = await page.evaluate(`return document.querySelector('#licenses-dialog .app-only').textContent;`);
await page.evaluate(`document.getElementById('licenses-dialog').close();`);

// A take at 20 s; its WAV is compressed in the background by the WebView's own worker.
await page.evaluate(`const a = document.getElementById('audio'); const s = new Promise(r => { a.addEventListener('seeked', r, {once: true}); setTimeout(r, 5000); }); a.currentTime = 20; await s;`);
await page.until(`document.getElementById('current-time').textContent === '00:20'`, 10000, 'playhead at 20 s');
await page.evaluate(`document.getElementById('set-a').click();`);
await pick('#take-input', take, 'take.wav', 'audio/wav');
await page.until(`document.getElementById('take-status').textContent.includes('录音已保存')`, 300000, 'take analysed');
const stored = `const db = await new Promise((resolve, reject) => { const r = indexedDB.open('tingqiang-practice-v1'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const all = await new Promise(resolve => { const r = db.transaction('assets').objectStore('assets').getAll(); r.onsuccess = () => resolve(r.result); }); db.close();`;
let started = Date.now();
await page.until(`(async () => { ${stored} return all.some(a => a.kind.startsWith('take:') && a.blob.type === 'audio/mpeg'); })()`, 300000, 'take compressed');
results.compactSeconds = Math.round((Date.now() - started) / 1000);
results.stored = await page.evaluate(`${stored} return all.map(a => [a.kind.replace(/:.*/, ''), a.blob.type, a.blob.size]);`);

// The comparison video, made with the phone's encoders, then handed to 发送／保存.
results.support = await page.evaluate(`const {videoSupport} = await import('./lib/share-video.mjs'); return videoSupport();`);
if (results.support.ok) {
  await page.evaluate(`document.getElementById('share-button').click(); document.getElementById('share-video').click();`);
  await page.until(`!document.getElementById('share-video-options').hidden`, 10000, 'video options');
  started = Date.now();
  await page.evaluate(`document.getElementById('share-video-run').click();`);
  const name = await handedOver(/对照\.mp4$/);
  results.videoSeconds = Math.round((Date.now() - started) / 1000);
  const file = pull('*.mp4', join(out, 'android-video.mp4'));
  results.video = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,profile,width,height,sample_rate:format=duration,size', '-of', 'compact', file], {encoding: 'utf8'}).trim().split(/\r?\n/);
  execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-']);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '12', '-i', file, '-frames:v', '1', join(out, 'android-frame.png')]);
}

// 一键备份 through the same sheet.
await page.evaluate(`document.querySelectorAll('dialog[open]').forEach(d => d.close()); document.getElementById('library-button').click();`);
await page.until(`!document.getElementById('backup-title').textContent.includes('本机的练习')`, 20000, 'library');
results.card = await page.evaluate(`return [document.getElementById('backup-title').textContent, document.getElementById('backup-detail').textContent, document.querySelector('#backup-card .hint').textContent];`);
await page.evaluate(`document.getElementById('backup-all').click();`);
const backupName = await handedOver(/^听腔备份-.*\.tqproj$/, 120000);
const backup = pull('*.tqproj', join(out, 'android-backup.tqproj'));
results.backup = {name: backupName, bytes: readFileSync(backup).length, magic: readFileSync(backup).subarray(0, 8).toString()};
assert.equal(results.backup.magic, 'TQBAK01\n');
await page.until(`document.getElementById('backup-detail').textContent.includes('都已备份')`, 20000, 'marked as backed up');
await page.evaluate(`document.getElementById('library-dialog').close();`);

// The QR code, read back by the phone's barcode reader when this WebView has one.
results.qr = await page.evaluate(`if (!('BarcodeDetector' in window)) return 'no BarcodeDetector in this WebView';
  const {qrSvg} = await import('./lib/qr.mjs'), {DOWNLOAD_PAGE} = await import('./lib/release.mjs');
  const image = new Image(); image.src = 'data:image/svg+xml,' + encodeURIComponent(qrSvg(DOWNLOAD_PAGE)); await image.decode();
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 400; canvas.getContext('2d').drawImage(image, 0, 0, 400, 400);
  const found = await new BarcodeDetector({formats: ['qr_code']}).detect(canvas);
  return found.map(f => f.rawValue);`);

// 检查更新 hands the download page to the phone's browser; the app itself stays offline.
await page.evaluate(`document.getElementById('help-button').click(); document.getElementById('check-update').click();`);
await sleep(4000);
results.afterCheckUpdate = sh('dumpsys activity activities').split(/\r?\n/).find(line => /mResumedActivity|topResumedActivity/.test(line))?.trim();
results.permissions = sh('dumpsys package com.tingqiang.app').split(/\r?\n/).filter(line => /android\.permission\.(INTERNET|RECORD_AUDIO)/.test(line)).map(line => line.trim());
sh('am start -n com.tingqiang.app/.MainActivity');
results.errors = errors;
console.log(JSON.stringify(results, null, 1));
assert.deepEqual(errors, []);
assert.ok(!results.permissions.some(line => line.includes('INTERNET')), 'the app must not ask for INTERNET');
console.log('android-cdp: ok');
client.close();
