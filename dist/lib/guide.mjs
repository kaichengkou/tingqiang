// The first-run tour: a few short steps, each lighting up the part of the page it explains.
// It opens once, for someone with no saved practice; 「快捷使用」 can show it again.
const KEY = 'tingqiang-guide';

export function guideSeen() { try { return localStorage.getItem(KEY) !== null; } catch { return true; } }
export function markGuideSeen() { try { localStorage.setItem(KEY, '1'); } catch { /* Shown again next time; harmless. */ } }

/**
 * steps: [{target: selector, title, text}]. onDemo is offered on the last step when given.
 * Returns {open()}.
 */
export function createGuide({dialog, steps, onDemo}) {
  const $ = selector => dialog.querySelector(selector);
  const spot = $('.guide-spot'), card = $('.guide-card');
  let index = 0, target = null;

  function place() {
    if (!dialog.open) return;
    const margin = 12, width = window.innerWidth, height = window.innerHeight;
    const rect = target?.getBoundingClientRect();
    if (!rect || !rect.width) {
      // Nothing to light up: the spot shrinks to a point, so its shadow still dims the page.
      Object.assign(spot.style, {left: `${width / 2}px`, top: `${height / 2}px`, width: '0px', height: '0px'});
      Object.assign(card.style, {left: `${Math.max(margin, (width - card.offsetWidth) / 2)}px`, top: `${Math.max(margin, (height - card.offsetHeight) / 2)}px`});
      return;
    }
    const pad = 6, top = Math.max(4, rect.top - pad), bottom = Math.min(height - 4, rect.bottom + pad);
    Object.assign(spot.style, {left: `${rect.left - pad}px`, top: `${top}px`, width: `${rect.width + pad * 2}px`, height: `${Math.max(0, bottom - top)}px`});
    // Below the lit part when it fits, else above, else over its lower edge.
    const cardHeight = card.offsetHeight, cardWidth = card.offsetWidth;
    let y = bottom + margin;
    if (y + cardHeight > height - margin) y = top - margin - cardHeight >= margin ? top - margin - cardHeight : Math.max(margin, height - margin - cardHeight);
    const x = Math.min(Math.max(margin, rect.left + rect.width / 2 - cardWidth / 2), width - margin - cardWidth);
    Object.assign(card.style, {left: `${Math.max(margin, x)}px`, top: `${y}px`});
  }

  function show(next) {
    index = Math.max(0, Math.min(steps.length - 1, next));
    const step = steps[index], last = index === steps.length - 1;
    target = document.querySelector(step.target);
    $('#guide-step').textContent = `${index + 1} / ${steps.length}`;
    $('#guide-title').textContent = step.title;
    $('#guide-text').textContent = typeof step.text === 'function' ? step.text() : step.text;
    $('#guide-back').hidden = index === 0;
    $('#guide-demo').hidden = !last || !onDemo?.available();
    $('#guide-next').textContent = last ? '开始使用' : '下一步';
    $('#guide-skip').hidden = last;
    target?.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'});
    place();
    requestAnimationFrame(place);
  }

  // Seen as soon as it is finished or skipped; the close event, which also covers Esc and the back button, comes a moment later.
  const finish = () => { markGuideSeen(); dialog.close(); };
  $('#guide-next').onclick = () => { if (index === steps.length - 1) finish(); else show(index + 1); };
  $('#guide-back').onclick = () => show(index - 1);
  $('#guide-skip').onclick = finish;
  $('#guide-demo').onclick = () => { finish(); onDemo.run(); };
  dialog.addEventListener('close', () => { markGuideSeen(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'ArrowRight' && index < steps.length - 1) show(index + 1);
    else if (event.key === 'ArrowLeft' && index > 0) show(index - 1);
  });

  return {
    open() {
      if (dialog.open) return;
      document.querySelectorAll('dialog[open]').forEach(other => other.close());
      dialog.showModal();
      window.addEventListener('resize', place);
      window.addEventListener('scroll', place, true);
      show(0);
      $('#guide-next').focus();
    },
  };
}
