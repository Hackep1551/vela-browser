export const $ = (selector, parent = document) => parent.querySelector(selector);
export const $$ = (selector, parent = document) => Array.from(parent.querySelectorAll(selector));
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
export const themes = {
  north: {
    title: 'Север',
    copy: 'Сияние, часы и вкладки сверху.',
    phoneCopy: 'Северное сияние и крупные часы.',
    icon: 'Mountain',
    layout: 'top',
    start: 'clock',
  },
  dawn: {
    title: 'Рассвет',
    copy: 'Светлые вкладки и знак Vela.',
    phoneCopy: 'Светлый фон и знак Vela.',
    icon: 'Sun',
    layout: 'top',
    start: 'brand',
  },
  orbit: {
    title: 'Орбита',
    copy: 'Лента значков и планета на фоне.',
    phoneCopy: 'Тёмный фон и планета.',
    icon: 'Orbit',
    layout: 'mini',
    start: 'sets',
  },
};
export const tints = { auto: 'В тон обоям', north: 'Синий', dawn: 'Светлый', orbit: 'Графит' };
export const layouts = {
  top: ['Сверху', 'PanelTop'],
  side: ['Сбоку', 'PanelLeft'],
  mini: ['Значки', 'GalleryVerticalEnd'],
};
export const starts = {
  clock: ['Часы', 'Clock3'],
  brand: ['Логотип', 'Feather'],
  sets: ['Приветствие', 'Orbit'],
};
export function icon(name, size = 18, cls = '') {
  if (!LIB.symbols[name]) throw new Error('Missing icon ' + name);
  return `<svg class="icon ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LIB.symbols[name]}</svg>`;
}
export const btn = (cmd, name, label, cls = '', size = 18, extra = '') =>
  `<button type="button" class="tool ${cls}" data-do="${cmd}" aria-label="${esc(label)}" title="${esc(label)}" ${extra}>${icon(name, size)}</button>`;
export const mark = (
  size = 30
) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 40 40" class="mark">
<path fill="var(--sail-a)" d="M2 7.8Q1.4 6.1 3.3 6h7.2c2.5 0 3.9 1 5 3.2L23 25l-5 10c-1.3-.4-2.4-1.5-3.2-3.1z"/>
<path fill="var(--sail-b)" d="M15.5 33.2c1.4-2.4 2.6-5.3 3.9-8.2l6.8-16.1C27.2 6.5 28.8 5 31.9 5H38L24.1 32.1c-1.6 3.1-5.8 4.6-8.6 1.1Z"/>
<path fill="var(--sail-c)" d="M18.5 27.1 25 12c-1.6 3.7-5.1 6.8-10 7.8Z"/>
</svg>`;
export const avatar = () => `<span class="avatar">${icon('UserRound', 16)}</span>`;
const google = `<path fill="#4285f4" d="M23.5 12.3c0-.8-.07-1.6-.21-2.3H12v4.5h6.45a5.53 5.53 0 01-2.4 3.59l3.84 2.98c2.24-2.07 3.61-5.11 3.61-8.77Z"/><path fill="#34a853" d="M12 24c3.24 0 5.97-1.07 7.96-2.94l-3.85-2.99c-1.07.72-2.44 1.14-4.11 1.14a7.13 7.13 0 01-6.75-4.94L1.3 17.3A12 12 0 0012 24Z"/><path fill="#fbbc05" d="M5.25 14.27a7.19 7.19 0 010-4.54L1.3 6.68a12 12 0 000 10.64Z"/><path fill="#ea4335" d="M12 4.78c1.77 0 3.36.61 4.61 1.8l3.42-3.42A11.54 11.54 0 0012 0 12 12 0 001.3 6.68l3.95 3.05A7.13 7.13 0 0112 4.78Z"/>`;
const detail = {
  google,
  gmail: `<path fill="#4285F4" d="M0 6v13q0 2 2 2h3V10L0 6Z"/><path fill="#34A853" d="M24 6v13q0 2-2 2h-3V10Z"/><path fill="#EA4335" d="M0 6q0-5 4-3l8 6 8-6q4-2 4 3l-12 9Z"/><path fill="#C5221F" d="m0 6 5 4V4Q0 0 0 6"/><path fill="#FBBC04" d="m24 6-5 4V4q5-4 5 2"/>`,
  youtube: `<rect width="24" height="17" y="3.5" rx="5" fill="#ff1531"/><path fill="#fff" d="M10 8.6v6.8l6-3.4Z"/>`,
  figma: `<path fill="#f24e1e" d="M12 0H8a4 4 0 1 0 0 8h4Z"/><path fill="#ff7262" d="M12 0h4a4 4 0 1 1 0 8h-4Z"/><path fill="#a259ff" d="M12 8H8a4 4 0 1 0 0 8h4Z"/><circle cx="16" cy="12" r="4" fill="#1abcfe"/><path fill="#0acf83" d="M12 16H8a4 4 0 1 0 4 4Z"/>`,
  notion: `<rect x="1" y="2" width="21" height="20" rx="3" fill="#fff"/><path fill="#151515" d="${LIB.logos.notion[0]}"/>`,
  telegram: `<circle r="11.9" cx="12" cy="12" fill="#27a8e9"/><path fill="white" d="M5 11.5 18.4 6.3q1.1-.3.8 1L17 18q-.25.9-1.25.35l-5-3.7q-.45-.32.16-.97l5.3-5q.17-.35-.32-.1l-7.02 4.58-3.78-1.18q-.8-.12-.09-.48Z"/>`,
  spotify: `<circle r="11" cx="12" cy="12" fill="#0c2116"/><path fill="#1ed760" d="${LIB.logos.spotify[0]}"/>`,
  yandex: `<circle r="12" cx="12" cy="12" fill="#fc3825"/><path fill="none" stroke="white" stroke-width="2" d="M15.6 20V5h-2.1c-5.5 0-6.6 6-2.5 8L7.5 20"/>`,
};
export function fav(id, size = 18) {
  if (id === 'home') return mark(size);
  if (id === 'settings') return icon('Settings', size);
  if (id === 'private') return icon('EyeOff', size);
  if (id === 'search') return icon('Search', size);
  const item = LIB.logos[id];
  if (!Object.hasOwn(LIB.logos, id) && !Object.hasOwn(detail, id)) return icon('Globe', size);
  const content =
    detail[id] ||
    `<path fill="${['github', 'rust', 'unsplash', 'vercel', 'mdnwebdocs', 'wikipedia'].includes(id) ? 'currentColor' : item[1]}" d="${item[0]}"/>`;
  return `<svg class="fav f-${id}" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${content}</svg>`;
}
let lastDay, dayLabel;
export function dateText(d = new Date()) {
  const day = d.toDateString();
  if (lastDay !== day) {
    lastDay = day;
    dayLabel = d
      .toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })
      .replace(/^./, (c) => c.toUpperCase());
  }
  return dayLabel;
}
const twoDigits = (value) => String(value).padStart(2, '0');
export const clock = (d = new Date()) => twoDigits(d.getHours()) + ':' + twoDigits(d.getMinutes());
export const mac = /Mac|iPhone|iPad/.test(navigator.platform);
export const mod = mac ? '⌘' : 'Ctrl';
export const countTabs = (n) =>
  n +
  ' ' +
  (n % 100 >= 11 && n % 100 <= 14
    ? 'вкладок'
    : n % 10 === 1
      ? 'вкладка'
      : n % 10 >= 2 && n % 10 <= 4
        ? 'вкладки'
        : 'вкладок');
