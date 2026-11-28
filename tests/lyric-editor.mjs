// 编辑唱词 end to end in headless Chrome over the DevTools Protocol (tests/cdp.mjs), no Playwright, measured against a
// real LRC as the answer:
//   node tests/lyric-editor.mjs <recording.mp3> <its.lrc>
// The words are typed in as plain text, then tapped at each line's true time plus a late or early press, with and
// without 自动对齐; 自动分句 is tried too. The errors against the LRC are printed: that is the point of this check.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchChrome, serveDist, skipGuide, sleep} from './cdp.mjs';

const [recording, lrcFile] = process.argv.slice(2);
if (!lrcFile) throw new Error('usage: node tests/lyric-editor.mjs recording.mp3 recording.lrc');
const parse = text => text.split(/\r?\n/).map(line => line.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.+)$/)).filter(Boolean).map(m => ({t: Number(m[1]) * 60 + Number(m[2]), text: m[3].replace(/<[^>]*>/g, '').trim()})).filter(l => l.text);
const truth = parse(readFileSync(lrcFile, 'utf8'));
const server = await serveDist(), chrome = await launchChrome(), downloads = mkdtempSync(join(tmpdir(), 'tingqiang-lrc-'));
const stats = times => {
  const errors = truth.map((line, i) => Math.abs((times[i] ?? Infinity) - line.t)).sort((a, b) => a - b);
  return {median: Math.round(errors[errors.length >> 1] * 100) / 100, within05: errors.filter(e => e <= 0.5).length, within1: errors.filter(e => e <= 1).length, of: errors.length};
};
try {
  const page = await chrome.newPage();
  await page.send('Page.addScriptToEvaluateOnNewDocument', {source: skipGuide});
  await page.send('Page.setInterceptFileChooserDialog', {enabled: true});
  await page.send('Page.bringToFront');
  await chrome.client.send('Browser.setDownloadBehavior', {behavior: 'allowAndName', downloadPath: downloads, eventsEnabled: true});
  await page.goto(server.url);
  await page.setFiles('#audio-input', [recording]);
  await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成')`, 180000, 'analysis');

  // ① The words as plain text, pasted as one paragraph and split at the punctuation.
  await page.evaluate(`document.getElementById('edit-lyrics').click();`);
  await page.until(`document.getElementById('lyric-editor').open`, 5000, 'editor');
  await page.evaluate(`const box = document.getElementById('editor-text'); box.value = ${JSON.stringify(truth.map(l => l.text).join('，') + '。')}; box.dispatchEvent(new Event('input')); document.getElementById('editor-split').click();`);
  assert.equal(await page.evaluate(`return document.getElementById('editor-count').textContent;`), `共 ${truth.length} 句`);

  // ② Tapping, as a person who presses a little late (and sometimes early) would.
  async function tap(snap, late) {
    await page.evaluate(`document.querySelector('#lyric-editor [data-step="text"]').click(); document.querySelector('#lyric-editor [data-step="tap"]').click(); document.getElementById('editor-snap').checked = ${snap};`);
    // Start from the first line again.
    await page.evaluate(`for (let i = 0; i < ${truth.length}; i++) document.getElementById('editor-undo').click();`);
    for (const [i, line] of truth.entries()) {
      const at = Math.max(0, line.t + late[i % late.length]);
      await page.evaluate(`const a = document.getElementById('audio'); const s = new Promise(r => { a.addEventListener('seeked', r, {once: true}); setTimeout(r, 5000); }); a.currentTime = ${at}; await s;`);
      await page.until(`Math.abs(document.getElementById('audio').currentTime - ${at}) < 0.05`, 5000, 'seek');
      await sleep(120);
      await page.evaluate(`document.getElementById('editor-mark').click();`);
    }
    assert.match(await page.evaluate(`return document.getElementById('editor-progress').textContent;`), new RegExp(`已标 ${truth.length} 句`));
    return exportTimes();
  }
  async function exportTimes() {
    const begin = chrome.client.waitFor(m => m.method === 'Browser.downloadWillBegin', 20000);
    await page.evaluate(`document.getElementById('editor-lrc').click();`);
    const {params: {guid, suggestedFilename}} = await begin;
    await chrome.client.waitFor(m => m.method === 'Browser.downloadProgress' && m.params.guid === guid && m.params.state === 'completed', 20000);
    const path = join(downloads, `${guid}-${suggestedFilename}`); renameSync(join(downloads, guid), path);
    const lines = parse(readFileSync(path, 'utf8'));
    assert.deepEqual(lines.map(l => l.text), truth.map(l => l.text));
    return lines.map(l => l.t);
  }
  const late = [0.25, 0.4, -0.15, 0.3, 0.1];
  const results = {lines: truth.length, tapped: stats(await tap(false, late)), snapped: stats(await tap(true, late))};

  // 自动分句 needs the separated voice: with the 京胡 in, it is not offered.
  await page.evaluate(`document.querySelector('#lyric-editor [data-step="tap"]').click();`);
  assert.equal(await page.evaluate(`return document.getElementById('editor-auto').disabled;`), true);

  // ③ Nudge one line and apply; the panel shows it.
  await page.evaluate(`document.querySelector('#lyric-editor [data-step="fine"]').click(); document.querySelectorAll('.editor-line')[2].click(); document.getElementById('editor-later').click(); document.getElementById('editor-done').click();`);
  results.panel = await page.evaluate(`return [...document.querySelectorAll('.lyric-row')].slice(0, 4).map(r => r.querySelector('.lyric-time').textContent);`);
  assert.equal(results.panel.length, 4);
  assert.equal(await page.evaluate(`return document.getElementById('lyrics-type').textContent;`), '手动校准');
  assert.deepEqual(chrome.errors, []);
  console.log(JSON.stringify(results, null, 1));
  assert.ok(results.snapped.within05 >= results.tapped.within05, 'snapping made taps worse');
  console.log('lyric-editor: ok');
} finally { await chrome.close(); server.close(); }
