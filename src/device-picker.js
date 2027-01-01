import { $, btn, esc, icon } from './kit.js';
import { pagedRows } from './library.js';

// The user can select across search results. Only the current page needs DOM nodes.
export function createPicker(entries) {
  const checked = new Set();
  let filter = '',
    page = 0,
    review = false;
  const label = () => (checked.size ? 'Отправить · ' + checked.size : 'Отправить');
  function results() {
    const text = filter.trim().toLowerCase();
    const indices = [];
    for (let i = 0; i < entries.length; i++) {
      if (review && !checked.has(i)) continue;
      const { p } = entries[i];
      if (!text || p.title.toLowerCase().includes(text) || p.url.toLowerCase().includes(text))
        indices.push(i);
    }
    return pagedRows(
      indices,
      page,
      'devicePage',
      (i) => {
        const { p, category } = entries[i];
        return (
          '<label class="option device-entry"><input type="checkbox" data-device-item="' +
          i +
          '" ' +
          (checked.has(i) ? 'checked' : '') +
          '><span>' +
          esc(p.title) +
          '<small>' +
          (category === 'star' ? 'Закладка' : 'Вкладка') +
          ' · ' +
          esc(new URL(p.url).host) +
          '</small></span></label>'
        );
      },
      48
    );
  }
  function update(next, search = filter) {
    const box = $('#device-results');
    if (!box) return;
    filter = search;
    page = next;
    box.innerHTML = results();
    const toggle = $('#drawer [data-do="deviceReview"]');
    if (toggle) toggle.setAttribute('aria-pressed', String(review));
    $('.drawbody', $('#drawer')).scrollTop = 0;
  }
  return {
    update,
    review() {
      review = !review;
      const field = $('#device-filter');
      if (field) field.value = '';
      update(0, '');
    },
    panel() {
      const back = '<button class="second" data-do="deviceBack">Назад</button>';
      if (!entries.length)
        return (
          '<p class="notice">Здесь появятся обычные сайты и закладки. Служебные и локальные адреса пропускаются.</p>' +
          back
        );
      return (
        '<div class="device-picker-head">' +
        (entries.length >= 10
          ? '<div class="device-picker-filter"><label class="library-search">' +
            icon('Search', 16) +
            '<input id="device-filter" type="search" maxlength="300" autocomplete="off" aria-label="Поиск по вкладкам и закладкам" placeholder="Название или адрес" value="' +
            esc(filter) +
            '"></label>' +
            btn(
              'deviceReview',
              'CheckCheck',
              'Только выбранные',
              '',
              18,
              'aria-pressed="' + review + '" ' + (checked.size ? '' : 'disabled')
            ) +
            '</div>'
          : '') +
        '<div class="device-picker-actions">' +
        back +
        '<button class="primary" data-do="deviceSend" ' +
        (checked.size ? '' : 'disabled') +
        '>' +
        icon('ArrowUpRight', 16) +
        '<span aria-live="polite">' +
        label() +
        '</span></button></div></div>' +
        '<div id="device-results">' +
        results() +
        '</div>'
      );
    },
    mark(field) {
      const i = Number(field.dataset.deviceItem);
      if (!entries[i]) return;
      if (field.checked) checked.add(i);
      else checked.delete(i);
      const send = $('#drawer [data-do="deviceSend"]');
      if (!send) return;
      send.disabled = !checked.size;
      $('span', send).textContent = label();
      const toggle = $('#drawer [data-do="deviceReview"]');
      if (toggle) toggle.disabled = !checked.size;
      if (review) {
        review = checked.size > 0;
        update(0);
      }
    },
    items: () => Array.from(checked, (i) => entries[i]),
  };
}
