// Syntax-checks every hand-written module, so a new file can't be forgotten, and checks that the version people see in
// the app is the one being built.
import {execFileSync} from 'node:child_process';
import {readFileSync, readdirSync} from 'node:fs';

for (const dir of ['dist', 'dist/lib', 'desktop', 'scripts', 'tests']) {
  for (const name of readdirSync(dir)) if (/\.[cm]?js$/.test(name)) execFileSync(process.execPath, ['--check', `${dir}/${name}`], {stdio: 'inherit'});
}
console.log('All modules parse.');

const {version} = JSON.parse(readFileSync('package.json', 'utf8'));
const {RELEASE} = await import(new URL('../dist/lib/release.mjs', import.meta.url));
const desktop = JSON.parse(readFileSync('desktop/package.json', 'utf8')).version;
if (RELEASE.version !== version || desktop !== version) throw new Error(`Versions differ: package.json ${version}, desktop ${desktop}, dist/lib/release.mjs ${RELEASE.version}.`);
if (!/^\d{4}-\d{2}-\d{2}$/.test(RELEASE.date)) throw new Error(`dist/lib/release.mjs: date must be YYYY-MM-DD, not ${RELEASE.date}.`);
// The download page (site/) tells people which version is newest, so it must name this one first.
const [newest] = JSON.parse(readFileSync('site/releases.json', 'utf8')).releases;
if (newest.version !== version || newest.date !== RELEASE.date) throw new Error(`site/releases.json starts with ${newest.version} (${newest.date}), the app is ${version} (${RELEASE.date}).`);
console.log(`Version ${version} everywhere.`);
