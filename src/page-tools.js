import { $, esc, icon } from './kit.js';
import { active, current, transientPage, privateMode, space, state as s } from './model.js';
import { paneEligible } from './panes.js';
import { externalLink } from './assistant-tools.js';

const languages = {
  ru: 'Русский',
  en: 'Английский',
  de: 'Немецкий',
  es: 'Испанский',
  fr: 'Французский',
  it: 'Итальянский',
  zh: 'Китайский',
  ja: 'Японский',
  tr: 'Турецкий',
  uk: 'Украинский',
};
const showing = () => !!$('#drawer[open][data-page="pageTools"]') && !privateMode();
const ready = (t) => paneEligible(t) && t.live && !t.loading && !transientPage(current(t));
const item = (name, symbol, title, subtitle = '') =>
  '<button class="option" data-do="' +
  name +
  '">' +
  icon(symbol, 18) +
  '<span>' +
  esc(title) +
  (subtitle ? '<small>' + esc(subtitle) + '</small>' : '') +
  '</span>' +
  icon('ChevronRight', 15) +
  '</button>';
let language = 'ru',
  offer = null;
const media = new Map();
function translationUrl() {
  if (!ready(active())) return '';
  const u = new URL(current().url);
  u.search = '';
  u.hash = '';
  return externalLink(u.href) || '';
}
export function toolsPanel() {
  if (privateMode()) return '';
  if (offer)
    return (
      '<div class="privacy-summary">' +
      icon('Languages', 22) +
      '<strong>Передать ' +
      (offer.url ? 'адрес' : 'текст') +
      ' Google?</strong></div><p class="notice">Перевод на ' +
      esc(languages[language].toLowerCase()) +
      ' откроется в новой вкладке. Проверьте, нет ли здесь личных данных.</p><div class="translate-text" dir="auto">' +
      esc(offer.value) +
      '</div><button class="primary" data-do="translateNow">Перевести</button><button class="second" data-do="translationCancel">Назад</button>'
    );
  const currentPage = ready(active());
  const players = [...media].filter(([t]) => ready(t) && space().tabs.includes(t));
  return (
    (currentPage
      ? '<label class="option"><span>Google Переводчик</span><select id="translate-language" aria-label="Язык перевода">' +
        Object.entries(languages)
          .map(
            ([k, v]) =>
              '<option value="' + k + '" ' + (language === k ? 'selected' : '') + '>' + v + '</option>'
          )
          .join('') +
        '</select></label>' +
        (translationUrl()
          ? item(
              'translatePage',
              'Languages',
              'Перевести страницу',
              'Передать адрес без параметров и фрагмента'
            )
          : '') +
        item('translateSelection', 'BookOpen', 'Перевести выделенное') +
        '<hr>' +
        (s.split?.includes(active().uid)
          ? item('comparePair', 'Columns2', 'Сравнить страницы', 'Vela AI · два коротких фрагмента')
          : '') +
        item('aiSelection', 'Sparkles', 'Объяснить выделенное') +
        item('aiVideo', 'FileText', 'Кратко о видео', 'По доступным субтитрам или открытой расшифровке') +
        '<p class="notice">Перед отправкой вы увидите точный текст.</p><hr>'
      : '') +
    '<h3>Аудио и видео</h3>' +
    (players.length
      ? players
          .map(([t, plays]) =>
            item(
              (plays ? 'pauseMedia:' : 'playMedia:') + t.uid,
              plays ? 'Pause' : 'Play',
              current(t).title,
              (plays ? 'Пауза' : 'Воспроизвести') + ' · ' + new URL(current(t).url).host
            )
          )
          .join('')
      : '<p class="notice">Здесь появятся плееры из обычных вкладок этого пространства.</p>')
  );
}
export function createPageTools({ api, send, open, ai }) {
  let call = 0,
    task,
    timer,
    repaint;
  function reset() {
    task = null;
    offer = null;
    clearTimeout(timer);
  }
  const refresh = () => {
    if (showing()) api.refreshPanel();
  };
  new MutationObserver(() => {
    if (!showing()) {
      reset();
      media.clear();
    }
  }).observe($('#drawer'), { attributes: true, attributeFilter: ['open', 'data-page'] });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'translate-language' && Object.hasOwn(languages, e.target.value))
      language = e.target.value;
  });
  const find = (id) => space().tabs.find((t) => t.uid === id);
  function request(t, action) {
    send('pageTool', { id: t.uid, action, call });
  }
  function begin(mode, action, ts) {
    reset();
    if (!ts.every(ready)) return api.toast('Дождитесь загрузки страниц');
    call++;
    task = { mode, action, tabs: ts.map((t) => ({ uid: t.uid, url: current(t).url })), parts: new Map() };
    timer = setTimeout(() => {
      reset();
      api.toast('Не удалось получить текст. Попробуйте ещё раз.');
    }, 4800);
    ts.forEach((t) => request(t, action));
  }
  function handle(msg, t) {
    if (!showing() || !ready(t) || !space().tabs.includes(t)) return;
    if (['media', 'play', 'pause'].includes(msg.action)) {
      if (msg.ok) media.set(t, !!msg.playing);
      else media.delete(t);
      clearTimeout(repaint);
      repaint = setTimeout(refresh, 65);
      return;
    }
    if (!task || msg.call !== call || task.action !== msg.action || !task.tabs.some((p) => p.uid === msg.id))
      return;
    const { tabs, parts, mode } = task;
    if (!msg.ok || !msg.text?.trim()) {
      reset();
      return api.toast(
        mode === 'aiVideo'
          ? 'Включите субтитры или откройте расшифровку видео'
          : mode === 'comparePair'
            ? 'Для сравнения нужен доступный текст на обеих страницах'
            : 'Сначала выделите текст на странице вне формы'
      );
    }
    parts.set(msg.id, msg.text);
    if (parts.size !== tabs.length) return;
    reset();
    if (!tabs.every((p) => ready(find(p.uid)) && current(find(p.uid)).url === p.url))
      return api.toast('Страница изменилась');
    if (mode === 'translateSelection') {
      offer = { at: current().url, value: msg.text.slice(0, 1400), url: false };
      refresh();
      return;
    }
    const question =
      mode === 'aiVideo'
        ? 'Кратко перескажи фрагмент видео, укажи основные моменты и время.'
        : mode === 'comparePair'
          ? 'Сравни две страницы по существу. Выдели различия, совпадения и то, чего не хватает для выбора.'
          : 'Объясни выделенный текст простыми словами.';
    const text = tabs
      .map((p, i) => i + 1 + '. ' + new URL(p.url).origin + '\n' + parts.get(p.uid))
      .join('\n\n');
    api.dismissAll();
    ai.offer(question, text, tabs.map((p) => new URL(p.url).host).join(' · '));
  }
  return {
    handle,
    command(name, i) {
      if (privateMode()) return false;
      switch (name) {
        case 'pageTools':
          reset();
          media.clear();
          api.showPanel(name);
          space()
            .tabs.filter(ready)
            .forEach((t) => request(t, 'media'));
          break;
        case 'playMedia':
        case 'pauseMedia': {
          const t = find(i);
          if (!media.has(t) || !ready(t)) break;
          request(t, name === 'playMedia' ? 'play' : 'pause');
          setTimeout(() => {
            if (showing() && ready(t)) request(t, 'media');
          }, 500);
          break;
        }
        case 'translatePage': {
          const url = translationUrl();
          if (url) {
            offer = { url: true, at: current().url, value: url };
            refresh();
          }
          break;
        }
        case 'translationCancel':
          reset();
          refresh();
          break;
        case 'translateNow': {
          if (!offer || !showing() || offer.at !== current().url) break;
          const u = new URL('https://translate.google.com/' + (offer.url ? 'translate' : ''));
          u.searchParams.set('sl', 'auto');
          u.searchParams.set('tl', language);
          u.searchParams.set(offer.url ? 'u' : 'text', offer.value);
          if (!offer.url) u.searchParams.set('op', 'translate');
          if (!open(u.href)) api.toast('Сократите выделенный текст или закройте лишние вкладки');
          break;
        }
        case 'translateSelection':
        case 'aiSelection':
          begin(name, 'selection', [active()]);
          break;
        case 'comparePair':
          if (s.split?.includes(active().uid)) begin(name, 'excerpt', s.split.map(find));
          break;
        case 'aiVideo':
          begin(name, 'transcript', [active()]);
          break;
        default:
          return false;
      }
      return true;
    },
  };
}
