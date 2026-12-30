// Fixed browser-owned program. Only typed data is supplied as the argument.
// No event bridge, OS input, keystrokes, screenshots, cookies or field values.
function velaGuide(options) {
  'use strict';
  const id = 'vela-assistant-pointer-' + options.pointer;
  const remove = () => {
    const node = document.getElementById(id);
    if (node?.dataset.velaAssistant === '1') node.remove();
  };
  if (options.op === 'cancel') {
    remove();
    return { ok: true };
  }
  if (window.top !== window || location.href !== options.at || !/^https?:$/.test(location.protocol))
    return { error: 'changed' };
  const exclude =
    'input,textarea,select,option,form,iframe,frame,object,embed,script,noscript,style,canvas,template,svg,[hidden],[inert],[aria-hidden="true"],[contenteditable],[autocomplete],[aria-disabled="true"],[role="textbox"],[role="searchbox"],[role="combobox"],[role="password"],[data-private],[data-sensitive],[data-1p-ignore],[data-vela-assistant]';
  const visible = (node) => {
    if (!node || node.closest(exclude)) return false;
    const r = node.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (
      typeof node.checkVisibility === 'function' &&
      !node.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
        opacityProperty: true,
        visibilityProperty: true,
      })
    )
      return false;
    const style = getComputedStyle(node);
    return style.display !== 'none' && style.visibility === 'visible' && style.opacity !== '0';
  };
  const login = () =>
    Array.from(
      document.querySelectorAll(
        'input[type="password"],input[autocomplete="one-time-code"],input[autocomplete*="cc-" i],input[autocomplete$="-password"]'
      )
    ).some((el) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    });
  if (login()) {
    remove();
    return { error: 'sensitive' };
  }
  if (options.op === 'scroll') {
    const dy = Math.round(innerHeight * 0.78) * (options.down ? 1 : -1);
    scrollBy({ top: dy, behavior: options.reduce ? 'instant' : 'smooth' });
    return { ok: true };
  }
  const clean = (s, limit) =>
    String(s || '')
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[…]')
      .replace(/(?:https?:\/\/|www\.)[^\s?#]+[?#]\S+/gi, '[ссылка]')
      .replace(
        /(?:password|passphrase|access.?token|api.?key|пароль|секрет|одноразовый код)\s*[:=]\s*\S+/gi,
        '[…]'
      )
      .replace(
        /\b(?:bearer|basic)\s+[A-Za-z0-9._~+\/=-]{5,}|(?:sk|ghp|github_pat|xox[baprs])[-_][a-z0-9_-]{5,}/gi,
        '[…]'
      )
      .replace(/\b\d{4,8}\b(?=\s*(?:код|code|otp)\b)|\b(?:otp|pin|code|код)\s*[:=]?\s*\d{4,8}\b/gi, '[…]')
      .replace(/[a-z0-9_-]{28,}|(?:\d[ -]?){13,19}/gi, '[…]')
      .slice(0, limit);
  const highRisk =
    /(?:\b(?:buy|checkout|pay|delete|save|publish|order|confirm|submit|send|subscribe|login|register|logout|install|download|accept|agree|transfer|authorize|password|payment|sign.?in|sign.?up|sign.?out|log.?in|log.?out|remove|allow)\b|войти|вход|выйти|зайти|аккаунт|парол|профиль|регистрац|отправ|оплат|купить|оформить|удал|сохран|подтверд|принять|заказ|подпис|отменить|скачать|перевести|разреш|соглас|авториз|добавить в корзину|голосова|опубликов)/i;
  const selector = 'a[href],button,[role="button"],[role="tab"],summary';
  const nameOf = (el) => {
    // Do not use label text from form fields or hidden descendants.
    const text = el.querySelector('form,[data-private],[data-sensitive],[data-1p-ignore]')
      ? ''
      : el.innerText;
    const alt = el.querySelector('img[alt]')?.alt;
    const values = [el.getAttribute('aria-label'), text, el.title, alt].filter(Boolean);
    if (values.some((v) => highRisk.test(v))) return '';
    return clean(values[0], 100);
  };
  const describe = (el, index) => {
    if (
      !visible(el) ||
      el.matches('[disabled],[aria-disabled="true"],[download],[form],[formaction]') ||
      el.querySelector('input,select,textarea,[contenteditable]')
    )
      return null;
    if (el.closest('form') || el.form || el.closest('[role="form"]')) return null;
    if (el.parentElement?.closest(selector)) return null;
    const label = nameOf(el);
    if (!label || highRisk.test(label) || label.includes('[…]')) return null;
    const link = el.matches('a[href]');
    let href = '';
    if (link) {
      let url;
      try {
        url = new URL(el.href);
      } catch {
        return null;
      }
      if (
        !/^https?:$/.test(url.protocol) ||
        url.username ||
        url.password ||
        url.href.length > 2048 ||
        /(^|\.)onion\.*$/i.test(url.hostname) ||
        /(?:^|\/)(?:auth|unsubscribe|delete|logout|signin|login|signout|payment|checkout|oauth|download)(?:[\/.?]|$)/i.test(
          url.pathname
        )
      )
        return null;
      href = url.href;
    } else if (
      !el.matches(
        'summary,button:not([type]),button[type="button" i],[role="tab"]:not(button),[role="button"]:not(button)'
      )
    )
      return null;
    return { index, label, href, kind: link ? 'link' : 'button' };
  };
  const all = document.querySelectorAll(selector);
  if (options.op === 'read') {
    // Prefer elements near the current reading position on long results pages.
    const choices = [],
      above = [];
    const scanning = scrollY > Math.max(50, innerHeight * 0.25);
    for (let i = 0; i < Math.min(all.length, 1800) && choices.length < 64; i++) {
      const el = all[i],
        up = scanning && el.getBoundingClientRect().bottom < 0;
      if (up && above.length === 64) continue;
      const c = describe(el, i);
      if (c) (up ? above : choices).push(c);
    }
    choices.push(...above.slice(0, 64 - choices.length));
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let content = '',
      nodes = 0;
    while (content.length < 6200 && nodes++ < 3200 && walker.nextNode()) {
      const n = walker.currentNode,
        el = n.parentElement;
      if (!n.textContent.trim() || !visible(el) || (scanning && el.getBoundingClientRect().bottom < 0))
        continue;
      const text = clean(n.textContent, 550);
      if (text) content += text + '\n';
    }
    return { ok: true, text: content.slice(0, 6200), choices };
  }
  const target = options.target;
  if (!target || !Number.isInteger(target.index)) return { error: 'changed' };
  let el = all[target.index];
  let current = describe(el, target.index);
  // A lazy-loading list may insert unrelated elements while the user is reading
  // the confirmation. Only re-identify a unique link with the exact same URL.
  if (target.kind === 'link' && (current?.href !== target.href || current?.label !== target.label)) {
    const same = [];
    for (let i = 0; i < Math.min(1800, all.length) && same.length < 2; i++) {
      if (!all[i].matches('a[href]') || all[i].href !== target.href) continue;
      const c = describe(all[i], i);
      if (c?.label === target.label) same.push(c);
    }
    if (same.length === 1) {
      current = same[0];
      el = all[current.index];
    }
  }
  if (
    !current ||
    current.label !== target.label ||
    current.kind !== target.kind ||
    current.href !== target.href
  ) {
    remove();
    return { error: 'changed' };
  }
  if (options.op === 'preview') {
    remove();
    // A wrapped link often has empty space at the middle of its bounding box.
    // Check the actual line fragments and reject targets under another control.
    const visiblePoint = () => {
      for (const r of Array.from(el.getClientRects()).slice(0, 24)) {
        const left = Math.max(r.left, 0),
          top = Math.max(r.top, 0);
        const w = Math.min(r.right, innerWidth) - left,
          h = Math.min(r.bottom, innerHeight) - top;
        if (w < 2 || h < 2) continue;
        for (const f of [0.5, 0.25, 0.75]) {
          const x = Math.floor(left + w * f),
            y = Math.floor(top + h / 2);
          const hit = document.elementFromPoint(x, y);
          if (hit && el.contains(hit) && hit.closest(selector) === el) return { x, y, box: r };
        }
      }
    };
    let point = visiblePoint();
    if (!point) {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      point = visiblePoint();
    }
    if (!point) return { error: 'covered' };
    const { x, y, box } = point;
    const overlay = document.createElement('div');
    Object.defineProperty(overlay, 'velaTarget', { value: el });
    overlay.id = id;
    overlay.setAttribute('aria-hidden', 'true');
    overlay.dataset.velaAssistant = '1';
    Object.assign(overlay.style, {
      position: 'fixed',
      zIndex: '2147483647',
      inset: '0',
      width: '100vw',
      height: '100vh',
      pointerEvents: 'none',
      overflow: 'hidden',
      margin: '0',
      padding: '0',
    });
    const root = overlay.attachShadow({ mode: 'closed' });
    const ring = document.createElement('div');
    Object.assign(ring.style, {
      position: 'absolute',
      top: box.top - 5 + 'px',
      left: box.left - 6 + 'px',
      height: box.height + 10 + 'px',
      width: box.width + 12 + 'px',
      boxSizing: 'border-box',
      borderRadius: '9px',
      outline: '2px solid #7376ff',
      background: '#8b92ff25',
      boxShadow: '0 0 0 4px #ffffff80,0 0 26px #6e72ff47',
    });
    const mouse = document.createElement('div');
    Object.assign(mouse.style, {
      position: 'absolute',
      left: x + 'px',
      top: y + 'px',
      display: 'flex',
      alignItems: 'end',
      color: '#fff',
      filter: 'drop-shadow(0 3px 5px #0b123648)',
    });
    const ns = 'http://www.w3.org/2000/svg',
      svg = document.createElementNS(ns, 'svg'),
      shape = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 28 32');
    svg.setAttribute('width', '28');
    svg.setAttribute('height', '32');
    shape.setAttribute('d', 'M2 2 L25 15 L14 18 L10 30 Z');
    shape.setAttribute('fill', '#6269eb');
    shape.setAttribute('stroke', 'white');
    shape.setAttribute('stroke-width', '2.2');
    shape.setAttribute('stroke-linejoin', 'round');
    svg.append(shape);
    const label = document.createElement('span');
    label.textContent = 'Vela';
    Object.assign(label.style, {
      margin: '0 0 -9px -8px',
      font: '600 12px/20px system-ui',
      background: '#555bdb',
      color: 'white',
      borderRadius: '10px',
      padding: '0 8px',
    });
    mouse.append(svg, label);
    root.append(ring, mouse);
    document.documentElement.append(overlay);
    if (!options.reduce && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      mouse.animate(
        [
          {
            transform:
              'translate(' + (innerWidth - x - 8) + 'px,' + Math.round(innerHeight * 0.65 - y) + 'px)',
            opacity: 0,
          },
          { opacity: 1, offset: 0.22 },
          { transform: 'translate(0,0)', opacity: 1 },
        ],
        { duration: 470, easing: 'cubic-bezier(.22,.76,.19,1)' }
      );
      ring.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, delay: 210, fill: 'both' });
    }
    setTimeout(() => overlay.remove(), 4500);
    return { ok: true, x, y };
  }
  if (options.op === 'commit') {
    const cursor = document.getElementById(id);
    const hit = document.elementFromPoint(options.x, options.y);
    remove();
    if (!cursor || cursor.velaTarget !== el || !hit || !el.contains(hit) || hit.closest(selector) !== el)
      return { error: 'covered' };
    if (el.matches('a[target="_blank"]')) location.assign(current.href);
    else {
      let delivered = false;
      const observe = (event) => {
        if (event.target === el) delivered = true;
      };
      el.addEventListener('click', observe, { capture: true, once: true });
      try {
        HTMLElement.prototype.click.call(el);
      } finally {
        el.removeEventListener('click', observe, true);
      }
      if (!delivered) return { error: 'blocked' };
    }
    return { ok: true };
  }
  return { error: 'unknown' };
}
