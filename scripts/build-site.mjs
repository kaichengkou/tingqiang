// Prepares site/, the download page that GitHub Pages publishes (.github/workflows/pages.yml):
//   node scripts/build-site.mjs
// It draws the page's QR code with the app's own encoder, copies the icon, and fills in the installer sizes from
// release/ when the installers are there. site/releases.json is written by hand: newest release first, and its
// version must be the one in package.json.
import {copyFileSync, existsSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {qrSvg} from '../dist/lib/qr.mjs';
import {DOWNLOAD_PAGE} from '../dist/lib/release.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)), site = join(root, 'site');
const {version} = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const releasesFile = join(site, 'releases.json'), releases = JSON.parse(readFileSync(releasesFile, 'utf8'));
if (releases.releases[0].version !== version) throw new Error(`site/releases.json starts with ${releases.releases[0].version}, package.json is ${version}.`);

writeFileSync(join(site, 'qr.svg'), qrSvg(DOWNLOAD_PAGE));
copyFileSync(join(root, 'dist', 'favicon.svg'), join(site, 'icon.svg'));
const latest = releases.releases[0];
for (const [kind, name] of [['android', `听腔-${version}.apk`], ['windows', `听腔-安装程序-${version}.exe`]]) {
  const file = join(root, 'release', name);
  if (existsSync(file)) latest[kind] = {bytes: statSync(file).size};
}
writeFileSync(releasesFile, `${JSON.stringify(releases, null, 2)}\n`);
console.log(`site/ ready for ${version}: qr.svg for ${DOWNLOAD_PAGE}, sizes ${latest.android?.bytes || '?'} / ${latest.windows?.bytes || '?'}.`);
