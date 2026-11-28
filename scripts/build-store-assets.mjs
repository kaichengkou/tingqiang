// Draws the Microsoft Store package's logos (desktop/build/appx/) from the app icon, at 100 % and 200 %:
//   node scripts/build-store-assets.mjs
// Uses headless Chrome over the DevTools Protocol (tests/cdp.mjs), so the icon's SVG is drawn the way browsers draw it.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {launchChrome} from '../tests/cdp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)), out = join(root, 'desktop', 'build', 'appx');
const icon = readFileSync(join(root, 'dist', 'favicon.svg'), 'utf8');
// [file name, width, height, kind]: square ones are the icon itself; the wide tile puts the name beside it.
const ASSETS = [['StoreLogo', 50, 50], ['Square44x44Logo', 44, 44], ['Square150x150Logo', 150, 150], ['Wide310x150Logo', 310, 150, 'wide'], ['SmallTile', 71, 71], ['LargeTile', 310, 310]];
mkdirSync(out, {recursive: true});
const chrome = await launchChrome();
try {
  const page = await chrome.newPage();
  await page.send('Page.navigate', {url: 'about:blank'});
  for (const [name, width, height, kind] of ASSETS) for (const scale of [100, 200]) {
    const w = Math.round(width * scale / 100), h = Math.round(height * scale / 100);
    const data = await page.evaluate(`
      const image = new Image(); image.src = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(icon)}); await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = ${w}; canvas.height = ${h};
      const c = canvas.getContext('2d');
      if (${JSON.stringify(kind)} === 'wide') {
        c.fillStyle = '#a34132'; c.fillRect(0, 0, ${w}, ${h});
        const size = ${h} * 0.62, left = ${w} * 0.16;
        c.drawImage(image, left, (${h} - size) / 2, size, size);
        c.fillStyle = '#fffaf0'; c.font = '600 ' + Math.round(${h} * 0.3) + 'px "SimSun", "Songti SC", serif'; c.textBaseline = 'middle';
        c.fillText('听腔', left + size + ${w} * 0.07, ${h} / 2 + ${h} * 0.02);
      } else {
        // A small margin, as Windows expects for tile and taskbar icons.
        const margin = Math.round(${w} * (${w} <= 50 ? 0.04 : 0.12));
        c.drawImage(image, margin, margin, ${w} - margin * 2, ${h} - margin * 2);
      }
      return canvas.toDataURL('image/png').split(',')[1];`);
    writeFileSync(join(out, `${name}.scale-${scale}.png`), Buffer.from(data, 'base64'));
  }
  console.log(`Wrote ${ASSETS.length * 2} logos to ${out}`);
} finally { await chrome.close(); }
