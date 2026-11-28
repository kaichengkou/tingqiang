// The arithmetic behind 编辑唱词 (lib/lyric-editor.mjs): splitting pasted text into lines, finding where the voice comes
// in, snapping a tap to it, guessing every line from the pauses, keeping times when the text is edited, and writing LRC.
// Times here are seconds on the recording's own clock.

const PUNCTUATION = /[，。！？；：、,.!?;:\s　]+/;

/** Lines from pasted text: one per line, and a line with punctuation becomes one line per phrase. */
export function splitText(text, {byPunctuation = false} = {}) {
  const rows = String(text || '').replace(/\r/g, '').split('\n');
  const pieces = byPunctuation ? rows.flatMap(row => row.split(PUNCTUATION)) : rows;
  return pieces.map(piece => piece.replace(/^[，。！？；：、,.!?;:\s　]+|[，。！？；：、,.!?;:\s　]+$/g, '')).filter(Boolean);
}

/**
 * Voiced stretches of an analysis ({points: [{t, hz}]}): [{start, end}], with breaths shorter than bridge seconds joined
 * and specks shorter than minimum dropped.
 */
export function voicedRuns(points = [], {bridge = 0.15, minimum = 0.12} = {}) {
  const runs = [];
  let run = null, step = points.length > 1 ? points[1].t - points[0].t : 0.02;
  for (const point of points) {
    if (point.hz) {
      if (run && point.t - run.end <= bridge + step) run.end = point.t;
      else { if (run) runs.push(run); run = {start: point.t, end: point.t}; }
    }
  }
  if (run) runs.push(run);
  return runs.filter(r => r.end - r.start + step >= minimum).map(r => ({start: r.start, end: r.end + step}));
}

/** Where the voice comes in after at least gap seconds of quiet. */
export function voiceOnsets(points, {gap = 0.25} = {}) {
  const runs = voicedRuns(points);
  return runs.filter((run, i) => i === 0 || run.start - runs[i - 1].end >= gap).map(run => run.start);
}

/** A tap moved to the nearest place the voice comes in, if there is one close by; people tap a little late more often than early. */
export function snapTime(t, onsets, {before = 0.6, after = 0.35} = {}) {
  let best = t, distance = Infinity;
  for (const onset of onsets) {
    if (onset < t - before || onset > t + after) continue;
    const d = Math.abs(onset - (t - 0.08));
    if (d < distance) { distance = d; best = onset; }
  }
  return best;
}

/**
 * A start time for each of count lines, from the pauses in the voice: the count − 1 longest pauses are taken as the
 * breaks between lines (过门 between 唱句 are longer than the breaths inside one). Null when there are too few pauses.
 * Works best on the separated voice; with the accompaniment in, the 京胡 fills the pauses.
 */
export function autoSplit(points, count) {
  const runs = voicedRuns(points, {bridge: 0.3, minimum: 0.2});
  if (count < 1 || runs.length < count) return null;
  const gaps = runs.slice(1).map((run, i) => ({index: i + 1, length: run.start - runs[i].end}));
  const breaks = gaps.sort((a, b) => b.length - a.length).slice(0, count - 1).map(gap => gap.index).sort((a, b) => a - b);
  return [runs[0].start, ...breaks.map(index => runs[index].start)];
}

/**
 * New lines for edited text, keeping the time of every line whose text is unchanged (matched in order, so deleting or
 * inserting a line leaves the others' times alone). Returns [{text, t, words, end?, from}], from being the old index or -1.
 */
export function carryTimes(old, texts) {
  const n = old.length, m = texts.length, table = Array.from({length: n + 1}, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = old[i].text === texts[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const from = new Array(m).fill(-1);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (old[i].text === texts[j]) { from[j] = i; i++; j++; } else if (table[i + 1][j] >= table[i][j + 1]) i++; else j++;
  }
  return texts.map((text, j) => from[j] >= 0 ? {...old[from[j]], text, from: from[j]} : {text, t: null, words: [], from: -1});
}

const stamp = t => { const cs = Math.max(0, Math.round(t * 100)); return `[${String(Math.floor(cs / 6000)).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}]`; };
/** An LRC file: one [mm:ss.xx] line per timed line, in time order; untimed lines go last without a time. */
export function toLrc(lines, title = '') {
  const timed = lines.filter(l => l.t !== null).sort((a, b) => a.t - b.t), untimed = lines.filter(l => l.t === null);
  return [...(title ? [`[ti:${title.replace(/[\[\]]/g, '')}]`] : []), '[re:听腔]', ...timed.map(l => `${stamp(l.t)}${l.text}`), ...untimed.map(l => l.text)].join('\r\n') + '\r\n';
}
