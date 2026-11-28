// 一键备份 and 从备份恢复, end to end in headless Chrome over the DevTools Protocol (tests/cdp.mjs), no Playwright:
//   node tests/backup-restore.mjs <take.wav>
// Two practices are made (the synthetic demo twice, one with an imported take), backed up into one .tqproj, restored
// into a fresh profile as if on a new phone, then restored again to check that practices already there are recognised.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchChrome, serveDist, skipGuide} from './cdp.mjs';

const [take] = process.argv.slice(2);
if (!take) throw new Error('usage: node tests/backup-restore.mjs take.wav');
const server = await serveDist(), downloads = mkdtempSync(join(tmpdir(), 'tingqiang-backup-'));
const text = (page, id) => page.evaluate(`return document.getElementById(${JSON.stringify(id)}).textContent;`);
const cards = page => page.evaluate(`return [...document.querySelectorAll('.project-card')].map(c => [c.querySelector('strong').textContent, c.querySelector('small').textContent, c.querySelector('.star-button').getAttribute('aria-pressed')]);`);
async function open(chrome) {
  const page = await chrome.newPage();
  await page.send('Page.addScriptToEvaluateOnNewDocument', {source: skipGuide});
  await page.send('Page.setInterceptFileChooserDialog', {enabled: true});
  await page.goto(server.url);
  return page;
}
async function demo(page) {
  await page.evaluate(`document.getElementById('analysis-status').textContent = ''; document.getElementById('demo-button').click();`);
  await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成')`, 90000, 'demo analysed');
  await page.until(`document.getElementById('project-save-status').textContent.includes('已保存')`, 20000, 'demo saved');
}
async function library(page) {
  await page.evaluate(`document.getElementById('library-button').click();`);
  await page.until(`document.querySelectorAll('.project-card').length && !document.getElementById('backup-title').textContent.includes('本机的练习')`, 20000, 'library');
}
let backupFile;
const first = await launchChrome();
try {
  const page = await open(first);
  await first.client.send('Browser.setDownloadBehavior', {behavior: 'allowAndName', downloadPath: downloads, eventsEnabled: true});
  await demo(page);
  await page.setFiles('#take-input', [take]);
  await page.until(`document.getElementById('take-status').textContent.includes('录音已保存')`, 120000, 'take saved');
  await demo(page);
  await library(page);
  const before = {title: await text(page, 'backup-title'), detail: await text(page, 'backup-detail'), button: await text(page, 'backup-all'), cards: await cards(page)};
  assert.match(before.title, /^2 个练习/);
  assert.match(before.detail, /还没有备份过/);
  assert.ok(before.cards.every(([, detail]) => detail.includes('未备份')), JSON.stringify(before.cards));

  const begin = first.client.waitFor(m => m.method === 'Browser.downloadWillBegin', 60000);
  await page.evaluate(`document.getElementById('backup-all').click();`);
  const {params: {guid, suggestedFilename}} = await begin;
  await first.client.waitFor(m => m.method === 'Browser.downloadProgress' && m.params.guid === guid && m.params.state === 'completed', 60000);
  backupFile = join(downloads, suggestedFilename); renameSync(join(downloads, guid), backupFile);
  assert.match(suggestedFilename, /^听腔备份-\d{4}-\d{2}-\d{2}\.tqproj$/);
  assert.equal(readFileSync(backupFile).subarray(0, 8).toString(), 'TQBAK01\n');
  await page.until(`document.getElementById('backup-detail').textContent.includes('都已备份')`, 20000, 'marked as backed up');
  const after = {detail: await text(page, 'backup-detail'), cards: await cards(page)};
  assert.ok(after.cards.every(([, detail]) => detail.includes('已备份')), JSON.stringify(after.cards));
  console.log(JSON.stringify({before, after, file: suggestedFilename, bytes: readFileSync(backupFile).length}));
  assert.deepEqual(first.errors, []);
} finally { await first.close(); }

// A new phone: an empty profile, then the backup file.
const second = await launchChrome();
try {
  const page = await open(second);
  await page.evaluate(`document.getElementById('import-project').click();`);
  await page.setFiles('#project-input', [backupFile]);
  await page.until(`document.getElementById('restore-dialog').open`, 20000, 'restore dialog');
  const offered = await page.evaluate(`return {info: document.getElementById('restore-info').textContent, rows: [...document.querySelectorAll('.restore-row')].map(r => [r.querySelector('strong').textContent, r.querySelector('small').textContent, r.querySelector('input').checked]), button: document.getElementById('restore-run').textContent};`);
  assert.equal(offered.rows.length, 2); assert.ok(offered.rows.every(row => row[2]));
  await page.evaluate(`document.getElementById('restore-run').click();`);
  await page.until(`!document.getElementById('restore-dialog').open && document.getElementById('library-dialog').open && document.querySelectorAll('.project-card').length === 2`, 60000, 'restored');
  await page.until(`document.getElementById('backup-detail').textContent.includes('都已备份')`, 20000, 'restored ones count as backed up');
  const restored = {detail: await text(page, 'backup-detail'), cards: await cards(page), sections: await page.evaluate(`return [...document.querySelectorAll('.library-section-head h3')].map(h => h.textContent);`)};
  assert.ok(restored.cards.every(([, , starred]) => starred === 'true'), JSON.stringify(restored.cards));
  assert.ok(restored.cards.some(([, detail]) => detail.includes('1 遍录音')), 'take restored');

  // The same backup again: both are recognised and start unticked.
  await page.evaluate(`document.getElementById('library-dialog').close(); document.getElementById('import-project').click();`);
  await page.setFiles('#project-input', [backupFile]);
  await page.until(`document.getElementById('restore-dialog').open`, 20000, 'restore dialog again');
  const again = await page.evaluate(`return [...document.querySelectorAll('.restore-row')].map(r => [r.querySelector('small').textContent, r.querySelector('input').checked]).concat([[document.getElementById('restore-run').disabled]]);`);
  assert.ok(again.slice(0, 2).every(([detail, checked]) => detail.includes('本机已有') && !checked), JSON.stringify(again));
  assert.equal(again[2][0], true);
  console.log(JSON.stringify({offered, restored, again}));
  assert.deepEqual(second.errors, []);
  console.log('backup-restore: ok', readdirSync(downloads));
} finally { await second.close(); server.close(); }
