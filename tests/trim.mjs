// 截取一段, end to end in headless Chrome over the DevTools Protocol (tests/cdp.mjs), no Playwright:
//   node tests/trim.mjs <long.mp3> <long.mp4> <short.mp3> [short.lrc]
// long.*: over 30 minutes, so they open 「选一段来练」 instead of being refused; short.mp3 is cut with A–B into a new
// practice, taking its timed lyrics along when an LRC is given.
import assert from 'node:assert/strict';
import {launchChrome, serveDist, skipGuide} from './cdp.mjs';

const [longMp3, longMp4, short, lrc] = process.argv.slice(2);
if (!short) throw new Error('usage: node tests/trim.mjs long.mp3 long.mp4 short.mp3 [short.lrc]');
const server = await serveDist(), chrome = await launchChrome(), results = {};
try {
  const page = await chrome.newPage();
  await page.send('Page.addScriptToEvaluateOnNewDocument', {source: skipGuide});
  await page.send('Page.setInterceptFileChooserDialog', {enabled: true});
  await page.send('Page.bringToFront');
  await page.goto(server.url);

  for (const [kind, file, from, to] of [['mp3', longMp3, 600, 780], ['mp4', longMp4, 1500.5, 1650]]) {
    const started = Date.now();
    await page.setFiles('#audio-input', [file]);
    await page.until(`document.getElementById('trim-dialog').open && document.querySelector('#trim-media ${kind === 'mp4' ? 'video' : 'audio'}')`, 30000, `${kind} trim dialog`);
    const opened = (Date.now() - started) / 1000;
    const intro = await page.evaluate(`return document.getElementById('trim-intro').textContent;`);
    // Seek the dialog's player and press the two buttons, as a person would.
    for (const [time, button] of [[from, 'trim-start'], [to, 'trim-end']]) {
      await page.evaluate(`const m = document.querySelector('#trim-media > *'); const wait = (event, ms = 10000) => new Promise(r => { m.addEventListener(event, r, {once: true}); setTimeout(r, ms); }); if (m.readyState < 1) await wait('loadedmetadata'); const seek = wait('seeked'); m.currentTime = ${time}; await seek; document.getElementById('${button}').click();`);
    }
    const range = await page.evaluate(`return document.getElementById('trim-range').textContent;`);
    await page.evaluate(`document.getElementById('analysis-status').textContent = ''; document.getElementById('trim-run').click();`);
    await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成')`, 180000, `${kind} cut analysed`);
    const loaded = await page.evaluate(`return {title: document.getElementById('filename').textContent, meta: document.getElementById('filemeta').textContent, duration: document.getElementById('duration').textContent};`);
    results[kind] = {opened, intro, range, loaded, seconds: (Date.now() - started) / 1000};
    console.log(JSON.stringify(results[kind]));
    assert.match(intro, /一次最多练 30 分钟/);
    // A video joined from several recordings has pauses in its sound, which the copy closes; the stretch can come out a little shorter.
    const seconds = Number(loaded.duration.slice(0, 2)) * 60 + Number(loaded.duration.slice(3));
    assert.ok(seconds <= Math.ceil(to - from) && seconds >= Math.floor(to - from) - 3, loaded.duration);
    assert.match(loaded.title, /（.*–.*）$/);
  }

  // A–B in a short practice becomes a practice of its own, lyrics and all.
  await page.evaluate(`document.getElementById('analysis-status').textContent = '';`);
  await page.setFiles('#audio-input', [short]);
  await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成') && !document.getElementById('filename').textContent.includes('long-')`, 180000, 'short analysed');
  if (lrc) {
    await page.setFiles('#lyrics-input', [lrc]);
    await page.until(`document.querySelectorAll('.lyric-row').length > 2`, 20000, 'lyrics');
  }
  const before = await page.evaluate(`return document.querySelectorAll('.lyric-row').length;`);
  for (const [time, id, shown] of [[30, 'set-a', '00:30'], [70, 'set-b', '01:10']]) {
    await page.evaluate(`const a = document.getElementById('audio'); const seek = new Promise(r => { a.addEventListener('seeked', r, {once: true}); setTimeout(r, 10000); }); a.currentTime = ${time}; await seek;`);
    // The point is taken from the playhead the page shows, so wait for it to arrive there.
    await page.until(`document.getElementById('current-time').textContent === '${shown}' && !document.getElementById('${id}').disabled`, 10000, `playhead at ${shown}`);
    await page.evaluate(`document.getElementById('${id}').click();`);
    await page.until(`document.getElementById('${id === 'set-a' ? 'a-time' : 'b-time'}').textContent.startsWith('${shown}')`, 5000, `${id} set`);
  }
  await page.until(`!document.getElementById('cut-range').hidden`, 5000, 'cut button');
  // The points come from the playhead the page shows, which follows the seek a frame or two later.
  assert.deepEqual(await page.evaluate(`return [document.getElementById('a-time').textContent, document.getElementById('b-time').textContent];`), ['00:30.0', '01:10.0']);
  await page.evaluate(`document.getElementById('analysis-status').textContent = ''; document.getElementById('cut-range').click();`);
  await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成') && document.getElementById('filename').textContent.includes('–')`, 180000, 'range analysed');
  const cut = await page.evaluate(`return {title: document.getElementById('filename').textContent, duration: document.getElementById('duration').textContent, lyrics: [...document.querySelectorAll('.lyric-row')].map(r => r.querySelector('.lyric-time').textContent + ' ' + r.querySelector('.lyric-text').textContent)};`);
  results.range = {before, cut};
  assert.equal(cut.duration, '00:40');
  if (lrc) { assert.ok(cut.lyrics.length > 0 && cut.lyrics.length < before, JSON.stringify(cut.lyrics)); assert.ok(cut.lyrics.every(line => !line.startsWith('待标记'))); }
  // The practice it came from is still there.
  await page.evaluate(`document.getElementById('library-button').click();`);
  await page.until(`document.querySelectorAll('.project-card').length >= 4`, 20000, 'library lists both');
  assert.deepEqual(chrome.errors, []);
  console.log(JSON.stringify(results, null, 1));
  console.log('trim: ok');
} finally { await chrome.close(); server.close(); }
