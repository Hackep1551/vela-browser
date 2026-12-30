import { btn, esc } from './kit.js';
import { current, internal, privateMode } from './model.js';

const key = 'vela.shield.v1';
const valid = (name) =>
  typeof name === 'string' && /^[a-z0-9-][a-z0-9.-]{0,252}$/i.test(name) && !name.endsWith('.');
let enabled = false;
let exceptions = [];
function domain() {
  if (privateMode() || internal(current())) return '';
  try {
    const name = new URL(current().url).hostname.replace(/\.$/, '');
    return valid(name) ? name : '';
  } catch {
    return '';
  }
}
export function shieldState() {
  return !enabled ? 'Выкл' : exceptions.includes(domain()) ? 'Исключение' : 'Вкл';
}

const toggle = (id, label, description, checked) =>
  '<label class="option toggle"><span>' +
  label +
  '<small>' +
  description +
  '</small></span>' +
  '<input type="checkbox" role="switch" data-shield="' +
  id +
  '" ' +
  (checked ? 'checked' : '') +
  '></label>';
export function shieldPanel() {
  if (privateMode()) return '';
  const host = domain();
  return (
    toggle('all', 'Блокировать рекламу и трекеры', 'В обычных вкладках Vela', enabled) +
    '<p class="notice">Локальный список известных рекламных и аналитических сетей. Некоторые объявления, включая встроенную видеорекламу, могут остаться.</p>' +
    (enabled && host ? toggle('site', 'Разрешить на этом сайте', esc(host), exceptions.includes(host)) : '') +
    (host ? '<button class="second" data-do="shieldReload">Перезагрузить страницу</button>' : '') +
    (exceptions.length
      ? '<hr><p class="notice">Исключения · ' +
        exceptions.length +
        '</p>' +
        exceptions
          .map(
            (name, i) =>
              '<div class="listing"><span class="option"><span dir="ltr">' +
              esc(name) +
              '</span></span>' +
              btn('shieldRemove:' + i, 'X', 'Убрать ' + name + ' из исключений', '', 15) +
              '</div>'
          )
          .join('')
      : '')
  );
}

export function createShield({ api, send }) {
  const apply = () => send('shield', { enabled, exceptions });
  function save() {
    apply();
    try {
      localStorage.setItem(key, JSON.stringify({ enabled, exceptions }));
    } catch {
      api.toast('Настройка сохранится до перезапуска');
    }
    api.refreshPanel();
  }
  document.addEventListener('change', (e) => {
    if (privateMode()) return;
    const input = e.target;
    const option = input.dataset.shield;
    if (!option) return;
    if (option === 'all') enabled = input.checked;
    else if (option === 'site' && enabled && domain()) {
      const host = domain();
      exceptions = exceptions.filter((item) => item !== host);
      if (input.checked) {
        if (exceptions.length >= 128) {
          input.checked = false;
          api.toast('Можно добавить до 128 исключений');
          return;
        }
        exceptions.push(host);
      }
    } else return;
    save();
  });
  return {
    init() {
      try {
        const value = JSON.parse(localStorage.getItem(key));
        enabled = value?.enabled === true;
        if (Array.isArray(value?.exceptions))
          exceptions = [...new Set(value.exceptions.filter(valid))].slice(0, 128);
      } catch {}
      apply();
    },
    command(name, i) {
      if (privateMode()) return name === 'shield' || name === 'shieldRemove' || name === 'shieldReload';
      if (name === 'shieldRemove') {
        if (Number.isInteger(i) && i >= 0 && i < exceptions.length) {
          exceptions.splice(i, 1);
          save();
        }
        return true;
      }
      if (name === 'shieldReload') {
        if (domain()) {
          api.dismissAll();
          api.action('reload');
        }
        return true;
      }
      return false;
    },
  };
}
