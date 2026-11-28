// Screenshots for the Microsoft Store listing, 1920×1080, from the synthetic demo (no 京剧 recording appears):
//   node scripts/store-screenshots.mjs
// Written to release/store-screenshots/ (not committed). Uses headless Chrome over tests/cdp.mjs.
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {launchChrome, serveDist, skipGuide, sleep} from '../tests/cdp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)), out = join(root, 'release', 'store-screenshots');
mkdirSync(out, {recursive: true});
const server = await serveDist(), chrome = await launchChrome();
const shoot = async (page, name) => {
  await sleep(700);
  const {data} = await page.send('Page.captureScreenshot', {format: 'png'});
  writeFileSync(join(out, name), Buffer.from(data, 'base64'));
  console.log(name);
};
try {
  const page = await chrome.newPage();
  await page.send('Emulation.setDeviceMetricsOverride', {width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false});
  await page.send('Page.addScriptToEvaluateOnNewDocument', {source: skipGuide});
  await page.goto(server.url);
  await page.evaluate(`document.getElementById('demo-button').click();`);
  await page.until(`document.getElementById('analysis-status').textContent.includes('分析完成')`, 120000, 'demo');
  // Second line selected, a little way in, so the curve and lyrics are both in view.
  await page.evaluate(`document.querySelectorAll('.lyric-row .lyric-text')[1]?.click(); const a = document.getElementById('audio'); a.currentTime = 7.5;`);
  await shoot(page, '1-曲线和唱词.png');
  await page.evaluate(`document.getElementById('edit-lyrics').click(); document.querySelector('#lyric-editor [data-step="fine"]').click(); document.querySelectorAll('.editor-line')[1]?.click();`);
  await shoot(page, '2-编辑唱词.png');
  await page.evaluate(`document.getElementById('lyric-editor').close(); document.getElementById('library-button').click();`);
  await page.until(`!document.getElementById('backup-title').textContent.includes('本机的练习')`, 20000, 'library');
  await shoot(page, '3-练习库和一键备份.png');
  await page.evaluate(`document.getElementById('library-dialog').close(); document.getElementById('share-button').click(); document.getElementById('share-app').click();`);
  await shoot(page, '4-分享.png');
} finally { await chrome.close(); server.close(); }
