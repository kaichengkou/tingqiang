// Keeps saved practices small. Separated voice and accompaniment come out as 16-bit WAV, about 10 MB a minute each,
// and takes are WAV too. Once a practice is saved, they are re-encoded here as MP3 while the app has nothing else to
// do: 192k for stereo, 128k for mono, about a fifth of the space, and no audible difference for practice.
//
// lamejs output decodes 1105 samples late in Chromium (LAME's 576-sample encoder delay plus the decoder's 529,
// measured at 44.1 and 48 kHz in tests/compact-alignment.mjs), so that many samples are left out at the start: the MP3
// then lines up with the original to the sample. The original recording is the person's own file and is never touched,
// and the track open right now stays WAV in memory until the practice is next opened.
import {encodeMp3, sniff, wavLayout} from './audio-export.mjs';

export const MP3_DELAY = 1105;
const RATES = [32000, 44100, 48000];

export const compactable = kind => kind === 'vocals' || kind === 'accompaniment' || /^take:/.test(kind);

/** MP3 settings for a stored WAV, or null when it stays as it is (not 16-bit PCM, an odd rate, under a second). */
export function compactPlan(head, size) {
  if (sniff(head) !== 'wav') return null;
  const layout = wavLayout(head, size);
  if (!layout || ![1, 0xfffe].includes(layout.code) || layout.bits !== 16 || layout.channels < 1 || layout.channels > 2) return null;
  if (!RATES.includes(layout.sampleRate) || layout.bytes / (2 * layout.channels) < layout.sampleRate) return null;
  return {kbps: layout.channels === 2 ? 192 : 128, skip: MP3_DELAY};
}

/** The MP3 that replaces blob, or null when blob stays. */
export async function compactBlob(blob, {signal} = {}) {
  const plan = compactPlan(new Uint8Array(await blob.slice(0, 65536).arrayBuffer()), blob.size);
  return plan && encodeMp3({wav: blob, skip: plan.skip}, plan.kbps, {signal});
}

/**
 * Works through every saved practice, one file at a time, whenever idle() says nothing heavier is running.
 * soon() asks for a pass (after a separation, a new take, or at start); stop() ends it for good (page closing).
 */
export function createCompactor({store, idle, onReplaced = () => {}}) {
  const checked = new Set();
  let timer = null, running = false, controller = null, stopped = false;
  const later = ms => { if (!stopped) { clearTimeout(timer); timer = setTimeout(pass, ms); } };
  async function next() {
    for (const project of await store.listProjects()) {
      for (const {kind, blob} of await store.allAssets(project.id)) {
        const key = `${project.id}/${kind}/${blob.size}/${blob.type}`;
        if (!compactable(kind) || blob.type === 'audio/mpeg' || checked.has(key)) continue;
        checked.add(key);
        return {project, kind, blob};
      }
    }
    return null;
  }
  async function pass() {
    if (running || stopped) return;
    if (!idle()) return later(5000);
    running = true;
    try {
      const item = await next();
      if (!item) return;
      controller = new AbortController();
      const mp3 = await compactBlob(item.blob, {signal: controller.signal});
      if (mp3 && mp3.size < item.blob.size && await store.replaceAsset(item.project.id, item.kind, item.blob, mp3)) {
        onReplaced({project: item.project.id, kind: item.kind, saved: item.blob.size - mp3.size});
      }
      later(300);
    } catch (error) {
      // A file that cannot be re-encoded simply stays as it is; the next one is tried a little later.
      if (error.name !== 'AbortError') later(2000);
    } finally { running = false; controller = null; }
  }
  return {
    soon(ms = 4000) { later(ms); },
    stop() { stopped = true; clearTimeout(timer); controller?.abort(); },
  };
}
