import { $, esc, icon } from './kit.js';
import { current, privateMode, state as s, space, searchTerm, realPage, newTab } from './model.js';

// Index the existing history only, on demand. No saved chat, second copy of the
// visit log, query embeddings or third-party request is needed for recall.
const command =
  /^(?:@(?:история|вчера|сегодня|позавчера|history|recall)|\/(?:history|resume)|вернуться к|продолжить (?:поиск|выбор|чтение|работу)|найди (?:у меня )?в истории|что я(?: (?:сегодня|вчера|позавчера))? (?:искал[аи]?|смотрел[аи]?|читал[аи]?|открывал[аи]?|делал[аи]?|гуглил[аи]?)|где я остановил(?:ся|ась))(?=[\s?.,!]|$)/iu;
export const recallPrefix = (q) =>
  command.test(q) ||
  /^(?:@|\/|продолжит|найди (?:у меня )?в ист|что я (?:вче|сегод|позавче)|вернуться к)/i.test(q);
export const isRecall = (text) => command.test(text.trim());
function stem(v) {
  let w = v.toLowerCase().replaceAll('ё', 'е');
  if (w.length >= 6)
    w = w.replace(/(?:ами|ями|ого|ему|ать|ить|ый|ые|ая|ую|ия|ях|ам|ом|ах|ой|а|я|е|и|ы|у|ю)$/u, '');
  return w;
}
function day(t) {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
const timeOf = (t) =>
  new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function recall(history, value, now = Date.now()) {
  const q = value.trim().toLowerCase();
  const when = /(?:^|[\s@])позавчера(?=[?!.\s]|$)/.test(q)
    ? -2
    : /(?:^|[\s@])вчера(?=[?!.\s]|$)/.test(q)
      ? -1
      : /(?:^|[\s@])сегодня(?=[?!.\s]|$)/.test(q)
        ? 0
        : null;
  const d = new Date(now);
  if (when !== null) d.setDate(d.getDate() + when);
  const terms = (
    q
      .replace(command, '')
      .replace(/вчера|сегодня|пожалуйста|позавчера/gu, '')
      .match(/[\p{L}\p{N}]{2,}/gu) || []
  )
    .filter((w) => !['про', 'на', 'по', 'за', 'для', 'мне', 'из', 'на', 'как', 'со', 'над'].includes(w))
    .map(stem)
    .slice(0, 10);
  const groups = new Map();
  const date = when === null ? null : day(d);
  let undated = 0;
  for (const p of history.slice(0, 2000)) {
    if (!p?.url || (date !== null && (!p.visited || day(p.visited) !== date))) continue;
    let host;
    try {
      host = new URL(p.url).hostname;
    } catch {
      continue;
    }
    // Old profiles stored only the time of day. Leave these pages searchable
    // without fabricating a date or grouping unrelated visits.
    const key = !p.visited ? 'undated-' + ++undated : p.trail || Math.floor(p.visited / 1200000) + '-' + host;
    let g = groups.get(key);
    if (!g)
      groups.set(key, (g = { pages: [], urls: new Set(), visited: p.visited || 0, query: '', score: 0 }));
    if (g.urls.has(p.url)) continue;
    g.urls.add(p.url);
    const search = searchTerm(p.url);
    if (search) g.query = search;
    const text = (p.title + ' ' + host + ' ' + (search || '')).toLowerCase().replaceAll('ё', 'е');
    const score = terms.filter((t) => text.includes(t)).length;
    if (g.pages.length < 12) g.pages.push(p);
    else if (score > g.score) g.pages[g.pages.length - 1] = p;
    g.score = Math.max(g.score, score);
  }
  return [...groups.values()]
    .filter((g) => g.score >= Math.min(terms.length, 1))
    .sort((a, b) => b.score - a.score || b.visited - a.visited)
    .slice(0, 20);
}
export function rememberVisit(t, p, time, now = Date.now()) {
  const prev = t.lastVisit;
  // A search creates a fresh group. Links followed in that tab and its
  // children stay in the group until 20 minutes of inactivity.
  let trail = prev && prev.visited && now - prev.visited < 1200000 && !searchTerm(p.url) ? prev.trail : null;
  if (!trail) trail = now.toString(36) + '-' + t.uid.toString(36);
  const record = { ...p, time, visited: now, trail };
  if (s.history[0]?.url === p.url) Object.assign(s.history[0], record);
  else s.history.unshift(record);
  t.lastVisit = s.history[0];
}
export function recallResults(q) {
  if (privateMode()) return '';
  const results = recall(s.history, q);
  return (
    results
      .map(
        (g, i) =>
          '<details class="recall-set" ' +
          (i === 0 ? 'open' : '') +
          '><summary><span>' +
          esc(g.query || g.pages[0].title) +
          '<small>' +
          esc(g.visited ? timeOf(g.visited) : 'Без даты') +
          ' · Страниц ' +
          g.pages.length +
          '</small></span></summary>' +
          g.pages
            .map(
              (p) =>
                '<button class="option" data-do="visit:' +
                s.history.indexOf(p) +
                '">' +
                icon('ArrowUpRight', 15) +
                '<span>' +
                esc(p.title) +
                '<small>' +
                esc(new URL(p.url).host) +
                '</small></span></button>'
            )
            .join('') +
          (g.pages.length > 1
            ? '<button class="second" data-do="resumeSet:' +
              i +
              '">Открыть вместе · ' +
              g.pages.length +
              '</button>'
            : '') +
          '</details>'
      )
      .join('') || '<p class="notice">В истории нет подходящих страниц. Попробуйте другой запрос.</p>'
  );
}
export function recallPanel() {
  if (privateMode()) return '<p class="notice">Доступно в обычной вкладке.</p>';
  return (
    '<label class="recall-find">' +
    icon('Search', 16) +
    '<input id="recall-query" type="search" autocomplete="off" placeholder="Тема или «вчера»" maxlength="250" value="' +
    esc(s.recall || '') +
    '"></label>' +
    '<p class="notice">Поиск на устройстве. Текст остаётся в Vela. Чтобы вернуться к теме, введите в поиске «продолжить выбор видеокарты».</p><div id="recall-results">' +
    recallResults(s.recall || '') +
    '</div>'
  );
}
export function createRecall({ api, canAdd, save }) {
  document.addEventListener('input', (e) => {
    if (e.target.id !== 'recall-query' || privateMode()) return;
    s.recall = e.target.value;
    $('#recall-results').innerHTML = recallResults(s.recall);
  });
  return {
    ask(text) {
      if (!isRecall(text)) return false;
      if (privateMode()) {
        api.toast('История доступна в обычной вкладке');
        return true;
      }
      s.recall = text.trim().slice(0, 250);
      api.showPanel('resume');
      return true;
    },
    open(i) {
      if (privateMode()) return;
      const g = recall(s.history, s.recall || '')[i];
      if (!g) return;
      const targets = g.pages.map((p) => realPage(p.url, p.title)).filter(Boolean);
      const existing = new Map(
        space()
          .tabs.filter((t) => !t.priv)
          .map((t) => [current(t).url, t])
      );
      const missing = targets.filter((p) => !existing.has(p.url));
      if (!canAdd(missing.length)) return api.toast('Не хватает свободных вкладок');
      api.dismissAll();
      for (const p of missing.reverse()) newTab(p, false);
      if (existing.has(targets[0]?.url)) space().active = existing.get(targets[0].url).uid;
      api.render('tabs');
      save();
    },
  };
}
