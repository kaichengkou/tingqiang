// The version people see and the day it was published, for 「关于听腔」 and 检查更新.
// scripts/check.mjs keeps the version equal to package.json's; bump both when releasing.
export const RELEASE = {version: '0.10.0', date: '2026-11-28'};

// 听腔's download page (site/, published by GitHub Pages). 检查更新 opens it in the system browser with the version
// in the address, and the page says whether there is a newer one: the app itself never goes online.
// android/.../MainActivity.java allows only this address.
export const DOWNLOAD_PAGE = 'https://kaichengkou.github.io/tingqiang/';

/** The download page, telling it which version and which kind of app is asking. */
export const updateUrl = (platform, version = RELEASE.version) => `${DOWNLOAD_PAGE}?v=${encodeURIComponent(version)}&from=${encodeURIComponent(platform)}`;

/** True once this version is over two months old: 检查更新 then gets a small dot, worked out without going online. */
export const releaseIsOld = (now = Date.now(), days = 60) => now - Date.parse(`${RELEASE.date}T00:00:00`) > days * 86400000;
