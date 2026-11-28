// The arithmetic behind 编辑唱词 (dist/lib/lyric-timing.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';
import {autoSplit, carryTimes, snapTime, splitText, toLrc, voiceOnsets, voicedRuns} from '../dist/lib/lyric-timing.mjs';

/** An analysis with the voice on during the given [start, end] stretches, 20 ms apart. */
function sung(stretches, length = 30) {
  const points = [];
  for (let t = 0; t < length; t = Math.round((t + 0.02) * 100) / 100) points.push({t, hz: stretches.some(([a, b]) => t >= a && t < b) ? 220 : null});
  return {points};
}

test('pasted text becomes one line per row, or per phrase when asked', () => {
  assert.deepEqual(splitText('将身儿来至在大街口\n\n  尊一声列位听从头  \n'), ['将身儿来至在大街口', '尊一声列位听从头']);
  assert.deepEqual(splitText('将身儿来至在大街口，尊一声列位听从头。\n小人名叫崇公道！', {byPunctuation: true}), ['将身儿来至在大街口', '尊一声列位听从头', '小人名叫崇公道']);
  assert.deepEqual(splitText('一句，'), ['一句']);
});

test('voiced stretches join breaths and drop specks', () => {
  const {points} = sung([[1, 2], [2.1, 3], [5, 5.06], [8, 9]]);
  const runs = voicedRuns(points);
  assert.equal(runs.length, 2);
  assert.ok(Math.abs(runs[0].start - 1) < 0.03 && Math.abs(runs[0].end - 3) < 0.05);
  assert.deepEqual(voiceOnsets(points).map(t => Math.round(t * 10) / 10), [1, 8]);
});

test('a tap snaps to the voice coming in close by, and stays put when nothing is near', () => {
  const onsets = [1, 8];
  assert.equal(snapTime(8.3, onsets), 8);
  assert.equal(snapTime(7.8, onsets), 8);
  assert.equal(snapTime(12, onsets), 12);
  assert.equal(snapTime(9, onsets), 9, 'too late for the onset at 8');
});

test('lines are guessed from the longest pauses', () => {
  // Three 唱句 with 过门 of 3 s and 4 s between them, and a breath inside the first.
  const {points} = sung([[1, 3], [3.6, 6], [9, 12], [16, 19]]);
  const starts = autoSplit(points, 3).map(t => Math.round(t * 10) / 10);
  assert.deepEqual(starts, [1, 9, 16]);
  assert.equal(autoSplit(points, 6), null, 'fewer pauses than lines');
});

test('editing the text keeps the times of unchanged lines', () => {
  const old = [{text: '甲', t: 1, words: []}, {text: '乙', t: 5, words: []}, {text: '丙', t: 9, words: []}];
  const lines = carryTimes(old, ['甲', '新', '丙', '丁']);
  assert.deepEqual(lines.map(l => [l.text, l.t, l.from]), [['甲', 1, 0], ['新', null, -1], ['丙', 9, 2], ['丁', null, -1]]);
  assert.deepEqual(carryTimes(old, ['乙', '丙']).map(l => l.t), [5, 9]);
});

test('LRC comes out in time order with centiseconds', () => {
  const text = toLrc([{text: '后', t: 65.257}, {text: '先', t: 3.5}, {text: '未定', t: null}], '三家店');
  assert.equal(text, '[ti:三家店]\r\n[re:听腔]\r\n[00:03.50]先\r\n[01:05.26]后\r\n未定\r\n');
});
