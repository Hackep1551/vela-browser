import { $, $$ } from './kit.js';
import { state as s } from './model.js';
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
export const calm = () => reduce.matches || !s.settings.smooth;
const ease = 'cubic-bezier(.21,.78,.24,1)';
export function animate(el, frames, ms = 215, curve = ease) {
  if (!el?.animate || calm()) return;
  return el.animate(frames, { duration: ms, easing: curve });
}
export function appear(el, way = 1) {
  animate(
    el,
    [
      { opacity: 0, translate: '0 ' + way * 6 + 'px' },
      { opacity: 1, translate: '0 0' },
    ],
    175
  );
}
// Exact solution for a critically damped spring, preserving velocity when retargeted.
function spring(paint) {
  let x = 0,
    v = 0,
    target = 0,
    prev = 0,
    raf = 0,
    timer = 0,
    done;
  // A suspended renderer can miss animation frames while a modal remains open.
  // Always converge to the latest requested position, also when changing direction.
  const settle = () => {
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    timer = raf = 0;
    x = target;
    v = 0;
    paint(x);
    const finish = done;
    done = undefined;
    finish?.();
  };
  const tick = (now) => {
    // The first display timestamp after idle can predate the user's action.
    now = Math.max(prev, now);
    // Cap individual jumps after idle. The wall-clock timer still bounds total duration.
    const dt = Math.min(0.022, Math.max(0.001, (now - prev) / 1000));
    prev = now;
    const k = 30,
      z = x - target,
      c = v + k * z,
      e = Math.exp(-k * dt);
    x = target + (z + c * dt) * e;
    v = (v - k * c * dt) * e;
    const outOfView = target === 0 && x < 0.02 && v <= 0;
    if (calm() || outOfView || (Math.abs(x - target) < 0.001 && Math.abs(v) < 0.04)) {
      settle();
      return;
    }
    paint(x);
    raf = requestAnimationFrame(tick);
  };
  return {
    get value() {
      return x;
    },
    set(value, vel = 0) {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      timer = raf = 0;
      done = undefined;
      x = value;
      v = vel;
      paint(x);
    },
    to(val, finish) {
      clearTimeout(timer);
      target = val;
      done = finish;
      if (calm()) {
        settle();
        return;
      }
      prev = performance.now();
      if (!raf) raf = requestAnimationFrame(tick);
      timer = setTimeout(settle, 460);
    },
  };
}
const sheet = $('#drawer');
const slide = spring((x) => {
  const val = Math.min(1, Math.max(0, x));
  sheet.style.setProperty('--veil', val * 0.22);
  sheet.style.opacity = String(Math.min(1, val * 3));
  sheet.style.transform = 'translate3d(' + (1 - val) * 103 + '%,0,0)';
});
let closing = false;
export function openDrawer() {
  sheet.classList.remove('closing');
  if (!sheet.open) {
    slide.set(0);
    sheet.showModal();
  }
  closing = false;
  slide.to(1);
}
export function closeDrawer(immediate = false) {
  if (!sheet.open) return;
  sheet.classList.add('closing');
  closing = true;
  const finish = () => {
    if (closing) {
      sheet.close();
      closing = false;
    }
  };
  if (immediate) {
    slide.set(0);
    finish();
  } else slide.to(0, finish);
}
export function drawerClosing() {
  return closing;
}
let drag;
sheet.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.drawhead') || e.target.closest('button') || e.button !== 0 || calm()) return;
  const x = slide.value;
  slide.set(x);
  drag = { x, start: e.clientX, prev: e.clientX, time: e.timeStamp, v: 0, width: sheet.offsetWidth };
  sheet.setPointerCapture(e.pointerId);
});
sheet.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dt = Math.max(1, e.timeStamp - drag.time);
  drag.v = ((e.clientX - drag.prev) * 1000) / dt / drag.width;
  drag.prev = e.clientX;
  drag.time = e.timeStamp;
  const val = drag.x - (e.clientX - drag.start) / drag.width;
  slide.set(Math.min(1, Math.max(0, val)), -Math.max(-4, Math.min(4, drag.v)));
});
export function dragEnd(e) {
  if (!drag) return;
  const snap = slide.value - (e.timeStamp - drag.time > 70 ? 0 : drag.v * 0.13);
  drag = null;
  if (snap < 0.66 && e.type !== 'pointercancel') closeDrawer();
  else openDrawer();
}
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) sheet.addEventListener(ev, dragEnd);

// Read bounds together, before starting any animation. Reading each tab after
// animating its neighbor forces a style update for every tab in the strip.
const movingTabs = new Set();
function stopMoves() {
  for (const animation of movingTabs) animation.cancel();
  movingTabs.clear();
}
function tabMove(el, frames, duration) {
  const animation = animate(el, frames, duration);
  if (!animation) return;
  movingTabs.add(animation);
  animation.onfinish = animation.oncancel = () => movingTabs.delete(animation);
}
export function measureTabs() {
  const list = $('.tablist');
  if (!list || s.android || calm()) return;
  const boxes = new Map();
  for (const t of list.children) boxes.set(t.dataset.id, t.getBoundingClientRect());
  // Capture the position in flight before measuring the next layout.
  stopMoves();
  return boxes;
}
export function moveTabs(boxes) {
  if (!boxes?.size || calm()) return;
  const list = $('.tablist');
  const clip = list.getBoundingClientRect();
  if (!clip.width || !clip.height) return;
  const moves = [];
  for (const el of list.children) {
    const now = el.getBoundingClientRect();
    if (now.left >= clip.right || now.right <= clip.left || now.top >= clip.bottom || now.bottom <= clip.top)
      continue;
    const prev = boxes.get(el.dataset.id);
    if (!prev) moves.push({ el });
    else {
      const x = prev.left - now.left,
        y = prev.top - now.top;
      if ((x || y) && Math.abs(x) < 460 && Math.abs(y) < 320) moves.push({ el, x, y });
    }
  }
  for (const { el, x, y } of moves) {
    if (x === undefined)
      tabMove(
        el,
        [
          { opacity: 0, transform: 'scale(.95)' },
          { opacity: 1, transform: 'scale(1)' },
        ],
        170
      );
    else
      tabMove(el, [{ transform: `translate3d(${x}px,${y}px,0)` }, { transform: 'translate3d(0,0,0)' }], 220);
  }
}

export function trackSelection(from) {
  const to = $('.tab.selected');
  if (!from || !to || calm()) return;
  const end = to.getBoundingClientRect();
  if (
    from.width < 1 ||
    end.width < 1 ||
    Math.abs(end.top - from.top) > 320 ||
    Math.abs(end.left - from.left) > 750
  )
    return;
  const dx = from.left - end.left,
    dy = from.top - end.top;
  if (!dx && !dy) return;
  const ghost = document.createElement('div');
  ghost.className = 'tab-surface';
  to.prepend(ghost);
  to.classList.add('tracking');
  const a = animate(
    ghost,
    [
      { transform: 'translate(' + dx + 'px,' + dy + 'px)', opacity: 0.62 },
      { transform: 'translate(0,0)', opacity: 1 },
    ],
    195
  );
  const finish = () => {
    to.classList.remove('tracking');
    ghost.remove();
  };
  if (a) a.oncancel = a.onfinish = finish;
  else finish();
}

// Measure actual visual positions, including an interrupted move and the live preview's scale.
const movingParts = ['.start,.studio', '.toolbar', '.horizontal', '#side'];
export function measureLayout() {
  return movingParts.map((selector) => $(selector)?.getBoundingClientRect());
}
export function animateLayout(previous) {
  const frame = $('#frame'),
    scale = frame.getBoundingClientRect().width / frame.offsetWidth;
  for (const [i, selector] of movingParts.entries()) {
    const el = $(selector);
    if (!el) continue;
    const from = previous[i],
      now = el.getBoundingClientRect();
    if (!now.width) continue;
    if (!from) {
      const entering = selector === '#side' ? '-18px 0' : '0 -20px';
      animate(
        el,
        [
          { opacity: 0, translate: entering },
          { opacity: 1, translate: '0 0' },
        ],
        250
      );
      continue;
    }
    const x = (from.left + from.width / 2 - now.left - now.width / 2) / scale;
    const y = (from.top + from.height / 2 - now.top - now.height / 2) / scale;
    if (selector === '#side' && from.width !== now.width) {
      animate(
        el,
        [
          { opacity: 0.5, translate: '-8px 0' },
          { opacity: 1, translate: '0 0' },
        ],
        215
      );
    } else if (Math.abs(x) + Math.abs(y) > 1) {
      animate(el, [{ translate: `${x}px ${y}px` }, { translate: '0px 0px' }], 300);
    }
  }
}
export function fadeScene(previous) {
  const backdrop = document.createElement('div');
  backdrop.className = 'previous-scene ' + previous;
  backdrop.setAttribute('aria-hidden', 'true');
  $('#web').prepend(backdrop);
  const animation = animate(backdrop, [{ opacity: 1 }, { opacity: 0 }], 260);
  if (animation) animation.onfinish = animation.oncancel = () => backdrop.remove();
  else backdrop.remove();
}
