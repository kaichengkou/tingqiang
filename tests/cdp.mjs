// Browser checks without Playwright: headless Chrome driven over the DevTools Protocol with Node's built-in WebSocket,
// and dist/ served by a small static server. Used by tests/storage-compact.mjs and the checks that follow it.
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {extname, join, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES = {'.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json'};
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Serves dist/ on a free local port, plus extra files at fixed paths ({'/__test/a.wav': 'C:/…/a.wav'}); resolves to {url, close}. */
export function serveDist({root = dist, extra = {}} = {}) {
  const server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://x').pathname);
    if (extra[pathname]) {
      response.writeHead(200, {'Content-Type': TYPES[extname(extra[pathname])] || 'application/octet-stream', 'Cache-Control': 'no-cache'});
      response.end(readFileSync(extra[pathname])); return;
    }
    const path = normalize(join(root, pathname));
    const file = path.endsWith('\\') || path.endsWith('/') ? join(path, 'index.html') : path;
    if (!file.startsWith(normalize(root)) || !existsSync(file) || !statSync(file).isFile()) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, {'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache'});
    response.end(readFileSync(file));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close()})));
}

/** A DevTools Protocol connection: send(method, params, sessionId), waitFor(predicate), on(listener). */
export async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error(`cannot connect to ${url}`)); });
  let next = 0;
  const pending = new Map(), listeners = new Set();
  ws.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.id && pending.has(message.id)) {
      const {resolve, reject} = pending.get(message.id); pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message} ${message.error.data || ''}`)); else resolve(message.result);
    } else for (const listener of listeners) listener(message);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++next; pending.set(id, {resolve, reject});
    ws.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
  });
  const waitFor = (predicate, timeout = 60000) => new Promise((resolve, reject) => {
    const listener = message => { if (predicate(message)) { clearTimeout(timer); listeners.delete(listener); resolve(message); } };
    const timer = setTimeout(() => { listeners.delete(listener); reject(new Error('event timeout')); }, timeout);
    listeners.add(listener);
  });
  return {send, waitFor, on: listener => listeners.add(listener), close: () => ws.close()};
}

/** Headless Chrome with a throwaway profile, muted. Resolves to {client, newPage, close}. */
export async function launchChrome({args = []} = {}) {
  const program = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const profile = mkdtempSync(join(tmpdir(), 'tingqiang-cdp-')), port = 9300 + Math.floor(Math.random() * 600);
  const chrome = spawn(program, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--mute-audio', '--autoplay-policy=no-user-gesture-required',
    '--no-first-run', '--no-default-browser-check', ...args, 'about:blank'], {stdio: 'ignore'});
  let address;
  for (let i = 0; i < 150 && !address; i++) { try { address = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; } catch { await sleep(100); } }
  if (!address) { chrome.kill(); throw new Error('Chrome did not start'); }
  const client = await connect(address), errors = [];
  async function newPage() {
    const {targetId} = await client.send('Target.createTarget', {url: 'about:blank'});
    const {sessionId} = await client.send('Target.attachToTarget', {targetId, flatten: true});
    const page = pageOf(client, sessionId);
    await page.send('Runtime.enable'); await page.send('Page.enable');
    client.on(m => { if (m.sessionId === sessionId && m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
    return page;
  }
  const close = async () => { client.close(); chrome.kill(); await sleep(500); try { rmSync(profile, {recursive: true, force: true}); } catch {} };
  return {client, newPage, close, errors};
}

/** evaluate(body) runs an async function body in the page and returns its value; until(expression) polls it. */
export function pageOf(client, sessionId) {
  const send = (method, params) => client.send(method, params, sessionId);
  async function evaluate(body) {
    const result = await send('Runtime.evaluate', {expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true, userGesture: true});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async function until(expression, timeout = 60000, label = expression) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await evaluate(`return !!(await (${expression}));`).catch(() => false)) return;
      await sleep(150);
    }
    throw new Error(`timed out waiting for ${label}`);
  }
  async function setFiles(selector, files) {
    const {root} = await send('DOM.getDocument', {depth: 0});
    const {nodeId} = await send('DOM.querySelector', {nodeId: root.nodeId, selector});
    await send('DOM.setFileInputFiles', {nodeId, files});
  }
  async function goto(url, ready = `document.readyState === 'complete' && document.getElementById('play-button')`) {
    await send('Page.navigate', {url}); await until(ready, 30000, `${url} loads`);
  }
  return {send, evaluate, until, setFiles, goto};
}

/** Skips the first-run guide in every page of this profile. */
export const skipGuide = `try { localStorage.setItem('tingqiang-guide', '1'); } catch {}`;
