// 编辑唱词, in three steps kept deliberately plain:
//   ① 唱词: paste or type the words, one line per 唱句 (or split a pasted paragraph at its punctuation);
//   ② 打点: listen and press one big button as each line begins; a press snaps to where the voice comes in, so
//      being a little early or late does not matter (lib/lyric-timing.mjs);
//   ③ 微调: drag a line's marker on the curve, or nudge it by a tenth of a second, and listen to that line alone.
// Times are kept on the recording's own clock while editing; applying them clears the old 校时 offset.
import {autoSplit, carryTimes, snapTime, splitText, toLrc, voiceOnsets} from './lyric-timing.mjs';
import {formatTime, hzToMidi} from './analysis.mjs?v=0.6';

const STEP_NAMES = ['text', 'tap', 'fine'];

/**
 * api: {state, audio, play(), pause(), seek(t), now() (the time being heard), apply(lines), toast(text),
 * download(blob, name)}. Returns {open()}.
 */
export function createLyricEditor(dialog, api) {
  const $ = id => dialog.querySelector(`#${id}`);
  const canvas = $('editor-strip'), context = canvas.getContext('2d');
  let lines = [], step = 'text', tapIndex = 0, selected = 0, onsets = [], view = 0, drag = null, frame = 0, stopAt = null, wasLooping = false, rate = 1;
  const points = () => api.state.analysis?.points || [];
  const span = () => Math.min(16, Math.max(6, api.state.duration || 16));

  function open() {
    const offset = api.state.lyricOffset || 0, shift = t => t === null || t === undefined ? t : Math.max(0, t + offset);
    lines = api.state.lyrics.map((line, index) => ({text: line.text, t: shift(line.t), words: (line.words || []).map(w => ({...w, t: shift(w.t)})), ...(line.end !== undefined ? {end: shift(line.end)} : {}), from: index}));
    $('editor-text').value = lines.map(line => line.text).join('\n');
    onsets = voiceOnsets(points());
    wasLooping = api.state.looping; api.state.looping = false; rate = api.audio.playbackRate;
    $('editor-slow').checked = false; selected = 0;
    show(!lines.length ? 'text' : lines.some(line => line.t === null) ? 'tap' : 'fine');
    dialog.showModal();
  }
  /** Leaving ① turns the text box back into lines, keeping the time of every line whose words did not change. */
  function readText() {
    const texts = splitText($('editor-text').value);
    if (texts.join('\n') === lines.map(line => line.text).join('\n')) return;
    lines = carryTimes(lines, texts);
  }
  function show(next) {
    if (step === 'text' && next !== 'text') readText();
    if (next !== 'text' && !lines.length) { api.toast('先在「唱词」里写下或粘贴唱词。'); next = 'text'; }
    step = next;
    for (const button of dialog.querySelectorAll('[data-step]')) button.setAttribute('aria-pressed', String(button.dataset.step === step));
    for (const panel of dialog.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== step;
    if (step === 'text') updateCount();
    if (step === 'tap') { const first = lines.findIndex(line => line.t === null); tapIndex = first < 0 ? 0 : first; updateTap(); }
    if (step === 'fine') { selected = Math.min(selected, lines.length - 1); centre(); renderLines(); }
    cancelAnimationFrame(frame); if (step === 'fine') frame = requestAnimationFrame(tick);
  }
  function updateCount() {
    const count = splitText($('editor-text').value).length;
    $('editor-count').textContent = count ? `共 ${count} 句` : '';
  }

  // ② 打点
  function updateTap() {
    const done = lines.filter(line => line.t !== null).length;
    $('editor-now').textContent = tapIndex < lines.length ? lines[tapIndex].text : '都标好了';
    $('editor-next').textContent = tapIndex < lines.length ? (lines[tapIndex + 1] ? `下一句：${lines[tapIndex + 1].text}` : '这是最后一句') : '可以到「微调」里逐句听一遍。';
    $('editor-progress').textContent = `第 ${Math.min(tapIndex + 1, lines.length)} / ${lines.length} 句 · 已标 ${done} 句`;
    $('editor-mark').disabled = tapIndex >= lines.length;
    $('editor-play').textContent = api.audio.paused ? '播放' : '暂停';
    // With the accompaniment in, the 京胡 fills the pauses and the guess is mostly wrong (1 line in 16 on 《三家店》);
    // even on the separated voice it got 5 in 16 (tests/desktop-cdp.mjs), so its row is hidden in index.html for now.
    const separated = api.state.analysisSource === 'vocals' && points().length;
    $('editor-auto').disabled = !separated;
    $('editor-auto-note').textContent = !points().length ? '要先等唱腔曲线分析完。' : separated ? '' : '先点「减弱伴奏」才能用：有伴奏时猜不准。';
  }
  function setTime(line, t) {
    // Word timings move with their line, so a 逐字 LRC keeps its shape.
    if (line.t !== null && line.words?.length) { const delta = t - line.t; line.words = line.words.map(w => ({...w, t: Math.max(0, w.t + delta)})); if (line.end !== undefined) line.end += delta; }
    else { line.words = []; delete line.end; }
    line.t = Math.max(0, Math.min(api.state.duration || Infinity, t));
  }
  function mark() {
    if (tapIndex >= lines.length) return;
    const heard = api.now();
    setTime(lines[tapIndex], $('editor-snap').checked ? snapTime(heard, onsets) : heard);
    tapIndex++; updateTap();
  }
  function undo() {
    if (!tapIndex) return;
    tapIndex--; lines[tapIndex].t = null;
    api.seek(Math.max(0, api.now() - 3)); updateTap();
  }
  function auto() {
    if (!points().length) return api.toast('唱腔曲线还没分析完，稍等一下再试。');
    if (api.state.analysisSource !== 'vocals') return api.toast('先点「减弱伴奏」，等人声曲线出来再自动分句。');
    const starts = autoSplit(points(), lines.length);
    if (!starts) return api.toast(`声音里的停顿不够分出 ${lines.length} 句。可以先「减弱伴奏」再试，或者手动打点。`, 6500);
    starts.forEach((t, i) => setTime(lines[i], t));
    api.toast('自动分好了，这是猜的：请在「微调」里逐句听一遍。', 6000);
    selected = 0; show('fine');
  }

  // ③ 微调
  function centre() {
    const t = lines[selected]?.t;
    view = Math.max(0, (t ?? api.now()) - span() * 0.3);
  }
  function renderLines() {
    const list = $('editor-lines'); list.replaceChildren();
    lines.forEach((line, index) => {
      const row = document.createElement('button'), time = document.createElement('time'), text = document.createElement('span');
      row.type = 'button'; row.className = 'editor-line'; row.classList.toggle('selected', index === selected); row.classList.toggle('untimed', line.t === null);
      time.textContent = line.t === null ? '未标' : formatTime(line.t, true); text.textContent = line.text;
      row.append(time, text);
      row.onclick = () => { selected = index; centre(); renderLines(); };
      list.append(row);
    });
    list.children[selected]?.scrollIntoView({block: 'nearest'});
    const line = lines[selected];
    $('editor-earlier').disabled = $('editor-later').disabled = $('editor-listen').disabled = !line || line.t === null;
  }
  function nudge(delta) {
    const line = lines[selected];
    if (!line || line.t === null) return;
    setTime(line, line.t + delta); renderLines(); draw();
  }
  function lineEnd(index) {
    const t = lines[index].t, next = lines.slice(index + 1).find(line => line.t !== null && line.t > t);
    return lines[index].end ?? next?.t ?? Math.min(api.state.duration || t + 8, t + 8);
  }
  function listen() {
    const line = lines[selected];
    if (!line || line.t === null) return;
    stopAt = lineEnd(selected); api.seek(line.t); api.play();
  }
  function hereNow() {
    const line = lines[selected];
    if (!line) return;
    setTime(line, api.now()); centre(); renderLines(); draw();
  }
  const width = () => canvas.clientWidth || 600;
  const toTime = x => view + x / width() * span(), toX = t => (t - view) / span() * width();
  function draw() {
    const w = width(), h = canvas.clientHeight || 130, ratio = devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    context.setTransform(ratio, 0, 0, ratio, 0, 0); context.clearRect(0, 0, w, h);
    context.font = '11px system-ui, sans-serif'; context.textBaseline = 'top';
    for (let s = Math.ceil(view); s < view + span(); s++) {
      const x = toX(s); context.fillStyle = s % 2 ? '#eef2e6' : '#e3e9d8'; context.fillRect(x, 0, 1, h - 16);
      if (s % 2 === 0) { context.fillStyle = '#9aa58c'; context.fillText(formatTime(s), x + 3, h - 14); }
    }
    // The curve: the original singer's pitch, as on the main chart.
    const [low, high] = api.state.yRange || [48, 84], y = hz => 8 + (1 - (hzToMidi(hz) - low) / Math.max(1, high - low)) * (h - 34);
    context.strokeStyle = '#b34936'; context.lineWidth = 1.6; context.beginPath();
    let drawing = false;
    for (const p of points()) {
      if (p.t < view - 0.1 || p.t > view + span() + 0.1) { drawing = false; continue; }
      if (!p.hz) { drawing = false; continue; }
      if (drawing) context.lineTo(toX(p.t), y(p.hz)); else context.moveTo(toX(p.t), y(p.hz));
      drawing = true;
    }
    context.stroke();
    lines.forEach((line, index) => {
      if (line.t === null || line.t < view - 1 || line.t > view + span()) return;
      const x = toX(line.t), chosen = index === selected;
      context.fillStyle = chosen ? '#b34936' : '#5d7a4e'; context.fillRect(x - (chosen ? 1 : 0.5), 0, chosen ? 3 : 1.5, h - 16);
      context.fillRect(x - 6, 0, 12, 6);
      context.fillText([...line.text].slice(0, 6).join(''), x + 5, 8 + (index % 2) * 13);
    });
    const now = api.now();
    if (now >= view && now <= view + span()) { context.fillStyle = '#3a6ea5'; context.fillRect(toX(now), 0, 1, h - 16); }
  }
  function tick() {
    if (stopAt !== null && api.now() >= stopAt) { stopAt = null; api.pause(); }
    // Keep the playhead in sight while listening.
    const now = api.now();
    if (!api.audio.paused && !drag && (now > view + span() * 0.85 || now < view)) view = Math.max(0, now - span() * 0.2);
    draw();
    if (dialog.open && step === 'fine') frame = requestAnimationFrame(tick);
  }
  canvas.addEventListener('pointerdown', event => {
    const box = canvas.getBoundingClientRect(), x = event.clientX - box.left;
    let near = -1, distance = 16;
    lines.forEach((line, index) => { if (line.t === null) return; const d = Math.abs(toX(line.t) - x) - (index === selected ? 4 : 0); if (d < distance) { distance = d; near = index; } });
    drag = {x, view, line: near, moved: false};
    if (near >= 0 && near !== selected) { selected = near; renderLines(); }
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag) return;
    const x = event.clientX - canvas.getBoundingClientRect().left;
    if (Math.abs(x - drag.x) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.line >= 0) setTime(lines[drag.line], toTime(x));
    else view = Math.max(0, drag.view - (x - drag.x) / width() * span());
    draw();
  });
  const release = event => {
    if (!drag) return;
    const x = event.clientX - canvas.getBoundingClientRect().left;
    // A tap on the strip, not a drag: go and listen there.
    if (!drag.moved && drag.line < 0) api.seek(Math.max(0, toTime(x)));
    if (drag.moved && drag.line >= 0) renderLines();
    drag = null;
  };
  canvas.addEventListener('pointerup', release); canvas.addEventListener('pointercancel', release);

  // Buttons and keys.
  for (const button of dialog.querySelectorAll('[data-step]')) button.onclick = () => show(button.dataset.step);
  $('editor-text').oninput = updateCount;
  $('editor-split').onclick = () => { $('editor-text').value = splitText($('editor-text').value, {byPunctuation: true}).join('\n'); updateCount(); };
  $('editor-mark').onclick = mark; $('editor-undo').onclick = undo; $('editor-skip').onclick = () => { if (tapIndex < lines.length) { tapIndex++; updateTap(); } };
  $('editor-play').onclick = async () => { if (api.audio.paused) await api.play(); else api.pause(); updateTap(); };
  $('editor-back').onclick = () => api.seek(Math.max(0, api.now() - 3));
  $('editor-slow').onchange = () => { api.audio.playbackRate = $('editor-slow').checked ? 0.75 : rate; };
  $('editor-auto').onclick = auto;
  $('editor-earlier').onclick = () => nudge(-0.1); $('editor-later').onclick = () => nudge(0.1);
  $('editor-listen').onclick = listen; $('editor-here').onclick = hereNow;
  $('editor-lrc').onclick = () => {
    if (step === 'text') readText();
    api.download(new Blob([toLrc(lines, api.state.title)], {type: 'text/plain;charset=utf-8'}), `${api.state.title || '唱词'}.lrc`);
  };
  $('editor-done').onclick = () => {
    if (step === 'text') readText();
    api.apply(lines); dialog.close();
  };
  dialog.addEventListener('keydown', event => {
    if (event.target.tagName === 'TEXTAREA' || event.target.tagName === 'INPUT' && event.target.type !== 'checkbox') return;
    if (step === 'tap' && (event.key === ' ' || event.key === 'Enter') && event.target.id !== 'editor-play') { event.preventDefault(); mark(); }
    if (step === 'fine' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) { event.preventDefault(); nudge(event.key === 'ArrowLeft' ? -0.1 : 0.1); }
  });
  dialog.addEventListener('close', () => {
    cancelAnimationFrame(frame); stopAt = null; api.pause();
    api.audio.playbackRate = rate; api.state.looping = wasLooping;
  });
  for (const name of ['play', 'pause']) api.audio.addEventListener(name, () => { if (dialog.open && step === 'tap') updateTap(); });
  return {open, steps: STEP_NAMES};
}
