import { $, btn, esc, icon } from './kit.js';
import { active, current, internal, privateMode, realPage, space, state as s, tab } from './model.js';

export const paneEligible = (t) => !!t && !t.priv && !t.empty && !t.error && !internal(current(t));
const origin = (t) => new URL(current(t).url).host;
export function splitCandidates() {
  const selected = active();
  return space().tabs.filter((t) => t !== selected && paneEligible(t));
}
export function createPanes({ api, open, send, schedule, canAdd, save }) {
  const make = (id, html) => {
    const el = document.createElement('div');
    el.id = id;
    el.hidden = true;
    el.innerHTML = html;
    $('#frame').append(el);
    return el;
  };
  const pair = make(
    'pair',
    '<div class="side-title"></div><div class="side-title"></div><div role="separator" aria-label="Размер страниц" aria-valuemin="25" aria-valuemax="75" tabindex="0" id="divider"></div>'
  );
  const grip = $('#divider', pair);
  const preview = make(
    'peek',
    '<section role="dialog" aria-label="Быстрый просмотр"><header>' +
      icon('Eye', 17) +
      '<span dir="auto"></span>' +
      btn('peekSplit', 'Columns2', 'Показать рядом') +
      btn('peekKeep', 'ArrowUpRight', 'Открыть во вкладке') +
      btn('peekClose', 'X', 'Закрыть просмотр · Esc') +
      '</header><div id="peek-content" role="status"></div></section>'
  );
  const hint = make('split-hint', icon('Columns2', 28) + 'Показать рядом');
  let peek,
    primary,
    area,
    vertical = false,
    fraction = 0.5,
    moving = false,
    hintSide = 0,
    lastHeader = '';
  const coords = (el, r) =>
    Object.assign(el.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
  function fit(f) {
    fraction = Math.min(0.75, Math.max(0.25, f));
    schedule();
  }
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    moving = true;
    pair.classList.add('sizing');
  });
  grip.addEventListener('pointermove', (e) => {
    if (!moving || !area || !grip.hasPointerCapture(e.pointerId)) return;
    fit(vertical ? (e.clientY - area.y) / area.h : (e.clientX - area.x) / area.w);
  });
  grip.addEventListener('lostpointercapture', () => {
    moving = false;
    pair.classList.remove('sizing');
  });
  grip.addEventListener('dblclick', () => fit(0.5));
  grip.addEventListener('keydown', (e) => {
    if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    e.stopPropagation();
    fit(fraction + (['ArrowDown', 'ArrowRight'].includes(e.key) ? 0.04 : -0.04));
  });
  function clearPeek(keep = false) {
    if (!peek) return;
    const t = peek;
    peek = null;
    preview.hidden = true;
    document.body.classList.remove('has-peek');
    if (!keep) send('close', { id: t.uid });
    schedule();
    return t;
  }
  function showPeek(url, from = active().uid) {
    const p = realPage(url);
    if (!p || privateMode() || !canAdd() || ![active().uid, ...(s.split || []), peek?.uid].includes(from))
      return;
    clearPeek();
    api.dismissAll();
    primary = active().uid;
    peek = tab(p);
    peek.temporary = true;
    open(peek, p);
    preview.hidden = false;
    document.body.classList.add('has-peek');
    $('[data-do="peekSplit"]', preview).hidden = !paneEligible(active());
    schedule();
  }
  preview.addEventListener('pointerdown', (e) => {
    if (e.target === preview) clearPeek();
  });
  function split(other, placeFirst = false) {
    if (!paneEligible(active()) || !paneEligible(other) || other === active()) return;
    s.split = placeFirst ? [other.uid, active().uid] : [active().uid, other.uid];
    fraction = 0.5;
    api.dismissAll();
    schedule();
  }
  function pushPeek(withSplit) {
    if (!peek || active().uid !== primary || privateMode() || !canAdd()) return;
    const t = clearPeek(true);
    t.temporary = false;
    if (active().empty) space().tabs.length = 0;
    space().tabs.push(t);
    if (withSplit && paneEligible(active())) split(t);
    else {
      s.split = null;
      space().active = t.uid;
    }
    api.render('tabs');
    save();
  }
  function remove(id) {
    if (peek && primary === id) clearPeek();
    if (s.split?.includes(id)) s.split = null;
  }
  function show(layout) {
    if (
      peek &&
      (primary !== active().uid || privateMode() || document.body.classList.contains('customizing'))
    )
      clearPeek();
    if (peek) {
      pair.hidden = true;
      const p = current(peek);
      const title = $('header span', preview);
      title.textContent = origin(peek);
      title.title = p.url;
      $('#peek-content').textContent = peek.error || (peek.loading ? 'Загрузка…' : '');
      const r = $('#peek-content').getBoundingClientRect();
      layout.id = peek.error ? null : peek.uid;
      layout.area = { x: Math.ceil(r.x), y: Math.ceil(r.y), w: Math.floor(r.width), h: Math.floor(r.height) };
      layout.masks = [];
      return;
    }
    if (hintSide || document.body.classList.contains('dropping-tab')) layout.covered = true;
    if (!s.split?.includes(active().uid) || !layout.area || layout.private) {
      pair.hidden = true;
      return;
    }
    const entries = s.split.map((id) => space().tabs.find((t) => t.uid === id));
    if (!entries.every(paneEligible)) {
      s.split = null;
      pair.hidden = true;
      return;
    }
    for (const t of entries) if (!t.live) open(t, current(t));
    const a = (area = layout.area);
    vertical = a.w < 660;
    const gap = s.android ? 18 : 12,
      header = s.android ? 38 : 32;
    const dim = (vertical ? a.h : a.w) - gap;
    const min = vertical ? 130 : 240;
    if (dim < min * 2) {
      pair.hidden = true;
      return;
    }
    const d = Math.max(min, Math.min(dim - min, Math.round(dim * fraction)));
    const cells = vertical
      ? [
          { ...a, h: d },
          { ...a, y: a.y + d + gap, h: dim - d },
        ]
      : [
          { ...a, w: d },
          { ...a, x: a.x + d + gap, w: dim - d },
        ];
    const divider = vertical ? { ...a, y: a.y + d, h: gap } : { ...a, x: a.x + d, w: gap };
    pair.hidden = false;
    pair.classList.toggle('stacked', vertical);
    coords(grip, divider);
    grip.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
    grip.setAttribute('aria-valuenow', String(Math.round((100 * d) / dim)));
    const labels = JSON.stringify(entries.map((t) => [t.uid, origin(t), active() === t]));
    cells.forEach((cell, i) => {
      const el = pair.children[i],
        t = entries[i];
      coords(el, { ...cell, h: header });
      if (labels !== lastHeader) {
        el.classList.toggle('is-focused', active() === t);
        el.innerHTML =
          '<button data-do="tab:' +
          t.uid +
          '" class="side-host"><span dir="ltr">' +
          esc(origin(t)) +
          '</span></button>' +
          (i === 0 ? btn('swapPanes', 'ArrowLeftRight', 'Поменять местами', '', 15) : '') +
          btn('expandPane:' + t.uid, 'Maximize2', 'Оставить эту страницу', '', 15);
      }
      cell.y += header;
      cell.h -= header;
      if (t === active()) layout.area = cell;
      else layout.beside = { id: t.uid, area: cell };
    });
    lastHeader = labels;
  }
  function command(name, i) {
    if (peek) {
      if (name === 'peekKeep' || name === 'peekSplit') {
        pushPeek(name === 'peekSplit');
        return true;
      }
      clearPeek();
      if (['peekClose', 'close', 'back', 'dismiss'].includes(name)) return true;
    }
    if (privateMode()) return false;
    if (name === 'pairTab') split(space().tabs.find((t) => t.uid === i));
    else if (name === 'swapPanes') {
      s.split?.reverse();
      fit(1 - fraction);
    } else if (name === 'expandPane') {
      s.split = null;
      api.activate(i);
      schedule();
    } else if (name === 'peekHistory') showPeek(s.history[i]?.url);
    else if (name === 'peekSaved') showPeek(s.bookmarks[i]?.url);
    else return false;
    return true;
  }
  function dragging(e, id, finish = false) {
    if (finish) {
      const side = hintSide;
      hintSide = 0;
      hint.hidden = true;
      document.body.classList.remove('dropping-tab');
      schedule();
      if (!side || e.type !== 'pointerup') return false;
      let target = space().tabs.find((t) => t.uid === id);
      if (!paneEligible(target)) return false;
      const from = active();
      if (target === from) target = splitCandidates().at(-1);
      if (!target) return false;
      split(target, from.uid === id ? side === 1 : side === -1);
      return true;
    }
    const r = $('#web').getBoundingClientRect();
    if (
      !paneEligible(active()) ||
      !paneEligible(space().tabs.find((t) => t.uid === id)) ||
      !splitCandidates().length
    )
      return;
    const inPage = e.clientY > r.top && e.clientY < r.bottom && e.clientX > r.left && e.clientX < r.right;
    const x = (e.clientX - r.left) / r.width;
    if (document.body.classList.contains('dropping-tab') !== inPage) {
      document.body.classList.toggle('dropping-tab', inPage);
      schedule();
    }
    hintSide = !inPage ? 0 : x < 0.3 ? -1 : x > 0.7 ? 1 : 0;
    hint.hidden = !hintSide;
    if (hintSide)
      coords(hint, {
        x: r.x + (hintSide > 0 ? r.width / 2 : 0) + 12,
        y: r.y + 12,
        w: r.width / 2 - 24,
        h: r.height - 24,
      });
  }
  return {
    show,
    showPeek,
    remove,
    dragging,
    command,
    clearPeek,
    temporary: (id) => (peek && peek.uid === id ? peek : null),
    isPreview: () => !!peek,
    focus(id) {
      if (!peek && s.split?.includes(id) && id !== active().uid && s.split.includes(active().uid))
        api.activate(id);
    },
  };
}
