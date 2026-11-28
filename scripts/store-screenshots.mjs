// Screenshots for the Microsoft Store listing, 1920×1080:
//   node scripts/store-screenshots.mjs
// Taken in the Windows client itself, so the wording is the client's, from the synthetic demo and a synthetic take
// (no 京剧 recording appears). The client runs through scripts/build-desktop.mjs with a throwaway profile, muted and
// without taking focus, and is driven over tests/cdp.mjs. Written to release/store-screenshots/ (not committed).
import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {connect, pageOf, skipGuide, sleep} from '../tests/cdp.mjs';

/** 16-bit mono WAV. */
function wav(samples, sampleRate) {
  const data = Buffer.alloc(samples.length * 2), header = Buffer.alloc(44);
  samples.forEach((s, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), i * 2));
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

// The demo's second line and the start of its third, sung the way a learner might: the high note a little flat, the
// second rise late and short of the top, a narrower vibrato. Times are the demo's; the take is placed at the second
// line (4.5 s), so take time 0 is 4.5 s.
function syntheticTake(sampleRate = 44100) {
  const from = 4.5, to = 11.8, length = Math.round((to - from) * sampleRate), samples = new Float32Array(length);
  const anchors = [[4.5, 426], [5.5, 380], [7, 327], [7.45, 322], [8.4, 293.66], [9.4, 293.66], [10.4, 412], [11.8, 498]];
  let phase = 0, index = 0;
  for (let i = 0; i < length; i++) {
    const t = from + i / sampleRate;
    while (index < anchors.length - 2 && t > anchors[index + 1][0]) index++;
    const a = anchors[index], b = anchors[index + 1], u = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
    const hz = a[1] * (b[1] / a[1]) ** (u * u * (3 - 2 * u)) * 2 ** (0.1 * Math.sin(t * 2 * Math.PI * 4.6) / 12);
    phase += 2 * Math.PI * hz / sampleRate;
    const resting = t > 7.45 && t < 8.4;
    const env = resting ? 0 : Math.min(1, (t - from) * 20, (to - t) * 10, Math.abs(t - 7.45) * 20, Math.abs(t - 8.4) * 20);
    samples[i] = env * (0.3 * Math.sin(phase) + 0.1 * Math.sin(2 * phase) + 0.05 * Math.sin(3 * phase));
  }
  return wav(samples, sampleRate);
}

const root = fileURLToPath(new URL('..', import.meta.url)), out = join(root, 'release', 'store-screenshots');
mkdirSync(out, {recursive: true});
const work = mkdtempSync(join(tmpdir(), 'tingqiang-store-')), profile = join(work, 'profile'), take = join(work, 'take.wav');
writeFileSync(take, syntheticTake());
const port = 9400 + Math.floor(Math.random() * 400);
const child = spawn(process.execPath, ['scripts/build-desktop.mjs', 'run', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--mute-audio'],
  {cwd: root, env: {...process.env, TINGQIANG_BACKGROUND: '1'}, stdio: 'ignore'});
// Dialogs focus their close button when they open; a mouse user does not see that ring, so it is dropped.
const shoot = async (page, name) => {
  await page.evaluate(`document.activeElement?.blur();`);
  await sleep(700);
  const {data} = await page.send('Page.captureScreenshot', {format: 'png'});
  writeFileSync(join(out, name), Buffer.from(data, 'base64'));
  console.log(name);
};
let client;
try {
  let target;
  for (let i = 0; i < 1200 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page' && t.url.startsWith('tingqiang:')); } catch {}
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('client page not found');
  client = await connect(target.webSocketDebuggerUrl);
  const page = pageOf(client);
  await page.send('Page.enable'); await page.send('Runtime.enable');
  await page.send('Page.setInterceptFileChooserDialog', {enabled: true});
  await page.send('Emulation.setDeviceMetricsOverride', {width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false});
  await page.send('Emulation.setScrollbarsHidden', {hidden: true});
  // A new profile opens with the guide; skip it and load again.
  await page.evaluate(skipGuide);
  await page.goto(target.url, `document.readyState === 'complete' && document.getElementById('demo-button')`);
  const shell = await page.evaluate(`return document.documentElement.className;`);
  if (!/\bdesktop\b/.test(shell)) throw new Error(`not the Windows client: ${shell}`);

  await page.evaluate(`document.getElementById('demo-button').click();`);
  await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成')`, 120000, 'demo');
  // The second line selected and sung once; the take lands at the line's start.
  await page.evaluate(`document.querySelectorAll('.lyric-row .lyric-text')[1]?.click();`);
  await page.until(`document.getElementById('a-time').textContent !== '—'`, 10000, 'second line selected');
  await page.setFiles('#take-input', [take]);
  await page.until(`document.getElementById('take-status').textContent.includes('录音已保存')`, 120000, 'take analysed');
  // A little way into the line, so the curve and lyrics are both in view.
  await page.evaluate(`const a = document.getElementById('audio'); a.pause(); const s = new Promise(r => { a.addEventListener('seeked', r, {once: true}); setTimeout(r, 3000); }); a.currentTime = 7.5; await s;`);
  await shoot(page, '1-曲线和唱词.png');
  await page.evaluate(`document.getElementById('edit-lyrics').click(); document.querySelector('#lyric-editor [data-step="fine"]').click(); document.querySelectorAll('.editor-line')[1]?.click();`);
  await shoot(page, '2-编辑唱词.png');
  await page.evaluate(`document.getElementById('lyric-editor').close(); document.getElementById('library-button').click();`);
  await page.until(`!document.getElementById('backup-title').textContent.includes('本机的练习')`, 20000, 'library');
  await shoot(page, '3-练习库和一键备份.png');
  await page.evaluate(`document.getElementById('library-dialog').close(); document.getElementById('share-button').click(); document.getElementById('share-app').click();`);
  await shoot(page, '4-分享.png');
} finally {
  client?.close();
  // The client runs under npx; end the whole tree, then its throwaway profile.
  if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {stdio: 'ignore'});
  await sleep(1500);
  try { rmSync(work, {recursive: true, force: true}); } catch {}
}
