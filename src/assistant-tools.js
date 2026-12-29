// This module handles *data*, never executable expressions or model-produced HTML.
import { onionAddress } from './model.js';

export const providers = {
  openai: ['OpenAI', 'https://api.openai.com/v1'],
  anthropic: ['Anthropic', 'https://api.anthropic.com/v1'],
  gemini: ['Google Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  deepseek: ['DeepSeek', 'https://api.deepseek.com/v1'],
  openrouter: ['OpenRouter', 'https://openrouter.ai/api/v1'],
  custom: ['Свой сервер', ''],
};
export const engines = {
  duckduckgo: ['DuckDuckGo', 'https://duckduckgo.com/?q='],
  yandex: ['Яндекс', 'https://ya.ru/search/?text='],
  bing: ['Bing', 'https://www.bing.com/search?q='],
  wikipedia: ['Википедия', 'https://ru.wikipedia.org/w/index.php?search='],
  brave: ['Brave Search', 'https://search.brave.com/search?q='],
  google: ['Google', 'https://www.google.com/search?q='],
};
const invalid = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
export function searchUrl(engine, query) {
  if (
    !Object.hasOwn(engines, engine) ||
    typeof query !== 'string' ||
    !query.trim() ||
    query.length > 500 ||
    invalid.test(query) ||
    onionAddress(query)
  )
    return null;
  try {
    return engines[engine][1] + encodeURIComponent(query.trim());
  } catch {
    return null;
  }
}
// Model-directed navigation is deliberately narrower than the normal address bar.
export function externalLink(value) {
  if (
    typeof value !== 'string' ||
    value.length > 1800 ||
    invalid.test(value) ||
    /[\s\\]/.test(value) ||
    !/^https:\/\//i.test(value)
  )
    return null;
  try {
    const u = new URL(value),
      host = u.hostname.replace(/\.+$/, '');
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      !host.includes('.') ||
      /^\d+(?:\.\d+){3}$/.test(host) ||
      host === 'vela.browser' ||
      /\.(?:onion|localhost|local|lan|internal|test|invalid|home|arpa)$/.test(host) ||
      /(?:^|\/)(?:checkout|payment|delete|logout|oauth|signout|unsubscribe|install|download)(?:\/|$)/i.test(
        u.pathname
      ) ||
      /\.(?:exe|bat|cmd|dmg|pkg|sh|msi|apk|scr|ps1|vbs|deb|rpm)$/i.test(u.pathname)
    )
      return null;
    return u.href;
  } catch {
    return null;
  }
}
export function validTool(call) {
  const a = call?.args;
  if (
    typeof call?.id !== 'string' ||
    !call.id ||
    call.id.length > 200 ||
    !a ||
    typeof a !== 'object' ||
    Array.isArray(a)
  )
    return false;
  const size = Object.keys(a).length;
  switch (call.name) {
    case 'read_page':
    case 'back':
      return !size;
    case 'search_web':
      return size === 2 && typeof a.engine === 'string' && !!searchUrl(a.engine, a.query);
    case 'open_url':
      return size === 1 && !!externalLink(a.url);
    case 'click':
      return size === 1 && Number.isInteger(a.target) && a.target >= 1 && a.target <= 64;
    case 'scroll':
      return size === 1 && ['up', 'down'].includes(a.direction);
    default:
      return false;
  }
}
export function pageExcerpt({ origin, text, choices }) {
  // The preview and the provider request use exactly the same string.
  return [
    origin,
    text.trim(),
    choices.length ? 'Доступные элементы' : '',
    ...choices.map(
      (c) =>
        c.target +
        '. ' +
        (c.kind === 'link' ? 'Ссылка' : 'Кнопка') +
        ' «' +
        c.label +
        '»' +
        (c.origin ? ' · ' + c.origin : '')
    ),
  ]
    .filter(Boolean)
    .join('\n');
}
export function conversation(history, tools) {
  // Trim complete exchanges only. An orphaned tool response is invalid for chat completions.
  const lines = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  for (let i = history.length - 1; i >= 0; i--) {
    let start = i;
    while (start > 0 && history[start].role !== 'user') start--;
    let turn = history.slice(start, i + 1);
    if (!tools) turn = turn.filter((v) => v.role !== 'tool' && !v.tool_calls);
    const length = encoder.encode(JSON.stringify(turn)).byteLength;
    if (bytes + length > 236000 || turn.length + lines.length > 56) break;
    lines.unshift(...turn);
    bytes += length;
    i = start;
  }
  return lines;
}
export const resultPair = (call, message, content) => [
  {
    role: 'assistant',
    content: message || '',
    tool_calls: [
      { id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } },
    ],
  },
  { role: 'tool', tool_call_id: call.id, content },
];
