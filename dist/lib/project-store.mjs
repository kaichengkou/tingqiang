const DB_NAME = 'tingqiang-practice-v1';
let opening, persistence;
// Pitch analyses live in their own records (v2), so routine position and setting saves stay small.
const storedAnalysis = ({energy, beats, ...analysis}) => analysis;
const projectRecord = ({analysis, takes = [], ...project}) => ({...project, takes: takes.map(({analysis, ...take}) => take)});
/** Analyses held by a project, keyed like its assets: 'reference' and 'take:<id>'. */
export function projectAnalyses(project) {
  return [['reference', project.analysis], ...(project.takes || []).map(take => [`take:${take.id}`, take.analysis])]
    .filter(([, analysis]) => analysis).map(([kind, analysis]) => ({kind, analysis}));
}
function database() {
  if (!globalThis.indexedDB) return Promise.reject(new Error('当前浏览器不支持本机保存。'));
  return opening ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 3);
    request.onupgradeneeded = event => {
      const db = request.result;
      if (event.oldVersion < 1) {
        db.createObjectStore('projects', {keyPath: 'id'});
        db.createObjectStore('shelf', {keyPath: 'id'});
        const assets = db.createObjectStore('assets', {keyPath: ['project', 'kind']});
        assets.createIndex('project', 'project');
      }
      if (event.oldVersion < 2) {
        const analyses = db.createObjectStore('analyses', {keyPath: ['project', 'kind']});
        analyses.createIndex('project', 'project');
        // v1 kept analyses inside each project record; move them out once.
        request.transaction.objectStore('projects').openCursor().onsuccess = ({target}) => {
          const cursor = target.result; if (!cursor) return;
          for (const {kind, analysis} of projectAnalyses(cursor.value)) analyses.put({project: cursor.value.id, kind, analysis: storedAnalysis(analysis)});
          cursor.update(projectRecord(cursor.value)); cursor.continue();
        };
      }
      // v3: 收藏 and backup marks live apart from the shelf, which every save rewrites.
      if (event.oldVersion < 3) db.createObjectStore('marks', {keyPath: 'id'});
    };
    request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
    request.onerror = () => { opening = null; reject(request.error); };
    request.onblocked = () => { opening = null; reject(new Error('请关闭其他听腔页面后重试保存。')); };
  });
}
const done = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('保存已中断')); });
const result = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

// A short fingerprint of what a person made in a practice (lyrics and their timing, readings, takes, stems), so a
// backup can tell whether a practice changed since. Position and display settings are left out on purpose.
function contentKey(p) {
  const text = JSON.stringify([p.title, p.lyrics?.map(l => [l.text, l.t, l.end]), p.lyricOffset, p.pronOverrides, p.takes?.map(t => [t.id, t.offset, t.voiceGain]), p.hasVocals]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash.toString(16).padStart(8, '0');
}
/** True when a practice holds something its owner made and could not get back by importing the file again. */
export const hasOwnWork = p => (p.takes?.length || 0) > 0 || !!p.lyricsEdited || Object.keys(p.pronOverrides || {}).length > 0;

/** Writes the project state plus only the assets and analyses that changed. */
export async function saveProject(project, {assets = [], analyses = [], removed = []} = {}) {
  // Ask once, at the first thing worth keeping, so low disk space can't silently evict recordings.
  persistence ||= navigator.storage?.persist?.().catch(() => {}) || true;
  const db = await database(), tx = db.transaction(['projects', 'shelf', 'assets', 'analyses'], 'readwrite'), completion = done(tx);
  tx.objectStore('projects').put(projectRecord(project));
  tx.objectStore('shelf').put({id: project.id, title: project.title, duration: project.duration, position: project.position, updatedAt: project.updatedAt, hasVocals: project.hasVocals, takes: project.takes?.length || 0,
    demo: !!project.demo, ownWork: hasOwnWork(project), contentKey: contentKey(project), sourceId: project.sourceId || null});
  for (const asset of assets) tx.objectStore('assets').put({project: project.id, kind: asset.kind, blob: asset.blob});
  for (const {kind, analysis} of analyses) tx.objectStore('analyses').put({project: project.id, kind, analysis: storedAnalysis(analysis)});
  for (const kind of removed) { tx.objectStore('assets').delete([project.id, kind]); tx.objectStore('analyses').delete([project.id, kind]); }
  await completion;
}
/** Every practice, most recently used first, with its marks (starred, backupKey, backupAt). */
export async function listProjects() {
  const db = await database(), tx = db.transaction(['shelf', 'marks']);
  const [shelf, marks] = await Promise.all([result(tx.objectStore('shelf').getAll()), result(tx.objectStore('marks').getAll())]);
  const byId = new Map(marks.map(mark => [mark.id, mark]));
  return shelf.map(item => ({starred: false, backupKey: null, backupAt: 0, ...byId.get(item.id), ...item})).sort((a, b) => b.updatedAt - a.updatedAt);
}
/** Merges patch into a practice's marks: {starred}, or {backupKey, backupAt} after a backup. */
export async function setMark(id, patch) {
  const db = await database(), tx = db.transaction('marks', 'readwrite'), completion = done(tx), marks = tx.objectStore('marks');
  const current = marks.get(id);
  current.onsuccess = () => marks.put({...current.result, ...patch, id});
  await completion;
}
export async function readProject(id) {
  const db = await database(), tx = db.transaction(['projects', 'analyses']);
  const [project, analyses] = await Promise.all([result(tx.objectStore('projects').get(id)), result(tx.objectStore('analyses').index('project').getAll(id))]);
  if (!project) return project;
  const stored = new Map(analyses.map(item => [item.kind, item.analysis]));
  return {...project, analysis: stored.get('reference') || null, takes: (project.takes || []).map(take => ({...take, analysis: stored.get(`take:${take.id}`) || null}))};
}
export async function readAsset(id, kind) {
  const db = await database();
  return (await result(db.transaction('assets').objectStore('assets').get([id, kind])))?.blob;
}
export async function allAssets(id) {
  const db = await database();
  return result(db.transaction('assets').objectStore('assets').index('project').getAll(id));
}
/**
 * Puts blob in place of the stored file kind, but only while that file is still the one that was read (same size and
 * type): a practice deleted or a take re-recorded in the meantime wins. True when it was replaced.
 */
export async function replaceAsset(id, kind, previous, blob) {
  const db = await database(), tx = db.transaction(['projects', 'assets'], 'readwrite'), completion = done(tx);
  let replaced = false;
  // Callbacks rather than await, so the check and the write stay inside one transaction.
  const project = tx.objectStore('projects').getKey(id);
  project.onsuccess = () => {
    if (project.result === undefined) return;
    const current = tx.objectStore('assets').get([id, kind]);
    current.onsuccess = () => {
      const blobNow = current.result?.blob;
      if (!blobNow || blobNow.size !== previous.size || blobNow.type !== previous.type) return;
      tx.objectStore('assets').put({project: id, kind, blob}); replaced = true;
    };
  };
  await completion;
  return replaced;
}
export async function deleteProject(id) {
  const db = await database(), tx = db.transaction(['projects', 'shelf', 'assets', 'analyses', 'marks'], 'readwrite'), completion = done(tx);
  tx.objectStore('projects').delete(id); tx.objectStore('shelf').delete(id); tx.objectStore('marks').delete(id);
  for (const name of ['assets', 'analyses']) {
    const request = tx.objectStore(name).index('project').openKeyCursor(IDBKeyRange.only(id));
    request.onsuccess = () => { const cursor = request.result; if (cursor) { tx.objectStore(name).delete(cursor.primaryKey); cursor.continue(); } };
  }
  await completion;
}
/** After a backup or a restore: these practices are safe as they are now. */
export async function markBackedUp(ids, at = Date.now()) {
  const db = await database(), tx = db.transaction(['shelf', 'marks'], 'readwrite'), completion = done(tx);
  for (const id of ids) {
    const item = tx.objectStore('shelf').get(id);
    item.onsuccess = () => {
      if (!item.result) return;
      const mark = tx.objectStore('marks').get(id);
      mark.onsuccess = () => tx.objectStore('marks').put({...mark.result, id, backupKey: item.result.contentKey, backupAt: at});
    };
  }
  await completion;
}
/** Bytes stored per practice: {total, stems}, keyed by practice id. Blob sizes only; no audio is read. */
export async function practiceSizes() {
  const db = await database(), sizes = new Map();
  for (const {project, kind, blob} of await result(db.transaction('assets').objectStore('assets').getAll())) {
    const entry = sizes.get(project) || {total: 0, stems: 0};
    entry.total += blob.size; if (kind === 'vocals' || kind === 'accompaniment') entry.stems += blob.size;
    sizes.set(project, entry);
  }
  return sizes;
}
