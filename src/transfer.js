import { realPage } from './model.js';

export const limits = { bookmarks: 6000, history: 2000 };
// A visit's original timestamp is part of its identity. A small clock skew must
// not turn a retry into a new visit. Treat implausible future dates as undated.
export const visitStamp = (stamp) =>
  Number.isSafeInteger(stamp) && stamp > 0 && stamp <= Date.now() + 86400000 ? stamp : 0;
const tooLarge = 'Файл слишком большой. Сократите список и повторите попытку.';
const badFile = 'Выберите экспорт закладок в HTML или JSON либо историю Chrome в JSON.';

function fromJSON(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(badFile);
  }
  if (Array.isArray(data?.['Browser History'])) return { history: data['Browser History'] };
  const roots = data?.roots && typeof data.roots === 'object' ? Object.values(data.roots) : [data];
  const stack = roots.reverse(),
    bookmarks = [];
  while (stack.length) {
    const item = stack.pop();
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.children)) {
      for (let i = item.children.length - 1; i >= 0; --i) stack.push(item.children[i]);
    } else if (item.type === 'url' || typeof item.uri === 'string') {
      bookmarks.push({ url: item.url || item.uri, title: item.name || item.title });
    }
  }
  if (!bookmarks.length) throw new Error(badFile);
  return { bookmarks };
}

export async function readPageFile(file) {
  if (file.size > 16 * 1024 * 1024) throw new Error(tooLarge);
  const text = (await file.text()).trimStart();
  if (text.startsWith('{')) return fromJSON(text);
  if (!text.startsWith('<')) throw new Error(badFile);
  // Keep all markup in an inert template. Only text and literal hrefs leave it.
  const template = document.createElement('template');
  template.innerHTML = text;
  const bookmarks = Array.from(template.content.querySelectorAll('a[href]'), (a) => ({
    url: a.getAttribute('href'),
    title: a.textContent,
  }));
  if (!bookmarks.length) throw new Error(badFile);
  return { bookmarks };
}

export function planImport(data, profile) {
  const plan = { bookmarks: [], history: [], skipped: 0, overflow: 0 };
  for (const kind of Object.keys(limits)) {
    const existing = new Set(profile[kind].map((p) => p.url));
    const room = Math.max(0, limits[kind] - profile[kind].length);
    for (const source of data[kind] || []) {
      const p = realPage(source?.url, source?.title);
      if (!p || existing.has(p.url)) {
        ++plan.skipped;
        continue;
      }
      existing.add(p.url);
      if (plan[kind].length >= room) {
        ++plan.overflow;
        continue;
      }
      if (kind === 'history') p.time = 'Импорт';
      plan[kind].push(p);
    }
  }
  return plan;
}

export function applyImport(plan, profile, persist) {
  const { bookmarks, history } = profile;
  const next = planImport(plan, profile);
  if (next.skipped || next.overflow) throw new Error('Список изменился. Повторите предпросмотр.');
  profile.bookmarks = bookmarks.concat(next.bookmarks);
  profile.history = history.concat(next.history);
  try {
    persist();
  } catch {
    profile.bookmarks = bookmarks;
    profile.history = history;
    throw new Error('Недостаточно места в профиле. Ваши закладки и история остались без изменений.');
  }
}

export async function uploadCSV(file, rpc) {
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error('Выберите непустой CSV размером до 10 МБ.');
  await rpc('csvBegin');
  const size = 64 * 1024;
  for (let offset = 0; offset < file.size; offset += size) {
    const bytes = new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
    let raw = '';
    for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    bytes.fill(0);
    await rpc('csvPart', { data: btoa(raw) });
  }
  return rpc('csvPreview');
}
