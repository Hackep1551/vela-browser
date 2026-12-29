import { $, esc, icon, mark } from './kit.js';
import { privateMode, state as s } from './model.js';

const releases = 'https://github.com/Hackep1551/vela-browser/releases/tag/';
const storageKey = 'vela-releases.v1';
const day = 24 * 60 * 60 * 1000;
const validTag = (tag) => typeof tag === 'string' && /^v?\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(tag);
const version = (tag) => tag.replace(/^v/, '');
const model = { enabled: true, status: 'idle', tag: '', last: 0, skipped: '', later: 0 };
const messages = {
  idle: 'Vela проверяет стабильные выпуски на GitHub.',
  checking: 'Проверяем выпуски на GitHub…',
  current: 'У вас последняя версия Vela',
  failed: 'Не удалось проверить обновления. Попробуйте ещё раз.',
  empty: 'На GitHub пока нет доступных выпусков.',
  limited: 'GitHub временно ограничил запросы. Попробуйте позже.',
};

export function updatesPanel() {
  if (privateMode()) return '<p class="notice">Проверить обновления можно в обычной вкладке.</p>';
  const { enabled, status, tag, skipped } = model;
  const available = status === 'available';
  const label = available ? 'Доступна Vela ' + version(tag) : messages[status];
  return `<section class="release-card" data-state="${status}" aria-label="Обновления Vela">
 <strong role="status">${icon(status === 'current' ? 'CircleCheck' : available ? 'ArrowUpRight' : 'RotateCw', 17)}${esc(label)}</strong>
 ${available ? `<button class="primary" data-do="releaseOpen">Открыть релиз на GitHub ${icon('ExternalLink', 15)}</button>` : ''}
 <button class="second" data-do="releaseCheck" ${status === 'checking' ? 'disabled' : ''}>Проверить обновления</button>
 ${available ? `<button class="text-link" data-do="releaseSkip">${skipped === tag ? 'Снова напоминать' : 'Пропустить эту версию'}</button>` : ''}
 </section>
 <label class="option toggle"><span>Уведомлять о новых версиях<small>Проверка на GitHub раз в сутки. Скачивание и установка вручную.</small></span>
 <input type="checkbox" role="switch" id="release-auto" ${enabled ? 'checked' : ''}></label>`;
}

export function createUpdates({ send, open, schedule, refresh, toast }) {
  const offer = document.createElement('section');
  offer.id = 'release-offer';
  offer.setAttribute('aria-label', 'Обновление Vela');
  offer.hidden = true;
  $('#frame').append(offer);
  let ready = false,
    testing = false,
    timer,
    timeout,
    requested = false;
  let due = 0;
  function persist() {
    try {
      const { enabled, last, skipped, later, tag, status } = model;
      localStorage.setItem(
        storageKey,
        JSON.stringify({ enabled, last, skipped, later, tag, status, installed: s.version })
      );
    } catch {
      toast('Не удалось сохранить настройку обновлений');
    }
  }
  function init(msg) {
    if (ready) return;
    testing = msg.testing === true;
    let data;
    try {
      data = JSON.parse(localStorage.getItem(storageKey));
    } catch {}
    model.enabled = data?.enabled !== false;
    const now = Date.now();
    if (data?.installed === s.version) {
      if (Number.isSafeInteger(data.last) && data.last <= now && data.last > now - day)
        model.last = data.last;
      if (validTag(data.skipped)) model.skipped = data.skipped;
      if (data.later <= now + day && Number.isSafeInteger(data.later)) model.later = data.later;
      if (model.last && ['current', 'empty', 'limited', 'failed'].includes(data.status))
        model.status = data.status;
      if (model.last && data.status === 'available' && validTag(data.tag)) {
        model.tag = data.tag;
        model.status = 'available';
      }
    }
    ready = true;
    due = Math.max(now + 10000, model.last + day);
    arm();
    sync();
  }
  function arm() {
    clearTimeout(timer);
    if (!ready || testing || !model.enabled) return;
    // A delayed timer only wakes the shell. A private or hidden tab never starts a request.
    timer = setTimeout(wake, Math.max(0, Math.min(day, due - Date.now())));
  }
  function wake() {
    if (!ready || testing || !model.enabled || privateMode() || document.hidden || navigator.onLine === false)
      return;
    if (Date.now() >= due) check(false);
    else arm();
  }
  function check(manual) {
    if (!ready || privateMode() || model.status === 'checking') return;
    clearTimeout(timer);
    requested = manual;
    model.status = 'checking';
    refresh();
    sync();
    timeout = setTimeout(() => receive({ status: 'failed' }), 18000);
    send('checkUpdates');
  }
  function receive(result) {
    if (model.status !== 'checking') return;
    clearTimeout(timeout);
    const previous = model.tag;
    const status = result?.status;
    if (status === 'available' && validTag(result.tag)) {
      model.tag = result.tag;
      if (model.tag !== previous) model.later = 0;
      model.status = 'available';
    } else {
      model.status = ['current', 'limited', 'empty'].includes(status) ? status : 'failed';
      model.tag = '';
    }
    model.last = Date.now();
    due = model.last + day;
    if (requested && model.status === 'available' && model.tag !== model.skipped) model.later = 0;
    persist();
    arm();
    refresh();
    sync();
  }
  function sync() {
    const about = $('#drawer[open][data-page="help"]');
    const visible =
      ready &&
      model.enabled &&
      model.status === 'available' &&
      model.tag !== model.skipped &&
      Date.now() >= model.later &&
      !privateMode() &&
      !about &&
      !document.body.classList.contains('customizing');
    if (visible && offer.dataset.tag !== model.tag) {
      offer.dataset.tag = model.tag;
      offer.innerHTML = `${mark(23)}<strong role="status">Доступна Vela ${esc(version(model.tag))}</strong>
     <span>Скачайте новую версию на GitHub</span>
     <button data-do="releaseLater">Позже</button>
     <button class="primary" data-do="releaseOpen">К релизу ${icon('ExternalLink', 14)}</button>`;
    }
    if (offer.hidden === visible) {
      offer.hidden = !visible;
      document.body.classList.toggle('release-visible', visible);
      schedule();
    }
    if (ready && !testing && model.enabled && model.status !== 'checking' && Date.now() >= due) wake();
  }
  function command(name) {
    if (!['releaseCheck', 'releaseLater', 'releaseSkip', 'releaseOpen'].includes(name)) return false;
    if (privateMode()) return true;
    if (name === 'releaseCheck') {
      check(true);
      return true;
    }
    if (model.status !== 'available' || !validTag(model.tag)) return true;
    if (name === 'releaseSkip') {
      model.skipped = model.skipped === model.tag ? '' : model.tag;
      model.later = 0;
    } else {
      if (name === 'releaseOpen' && !open(releases + model.tag)) {
        toast('Закройте несколько вкладок и повторите попытку');
        return true;
      }
      model.later = Date.now() + day;
    }
    persist();
    refresh();
    sync();
    return true;
  }
  document.addEventListener('change', (e) => {
    if (e.target.id !== 'release-auto' || privateMode()) return;
    model.enabled = e.target.checked;
    persist();
    arm();
    sync();
  });
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  return { init, sync, command, receive };
}
