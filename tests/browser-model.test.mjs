// Exercise the real native model with no renderer or network access.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { runInNewContext } from 'node:vm';

const bundle = await build({ entryPoints: ['src/model.js'], write: false, format: 'cjs', bundle: true });
function model() {
  const module = { exports: {} };
  const storage = new Map();
  runInNewContext(bundle.outputFiles[0].text, {
    module,
    URL,
    LIB: { logos: { notion: [''], spotify: [''] }, symbols: {} },
    document: { body: { dataset: { theme: 'north', entry: 'main' } } },
    navigator: { platform: 'Win32' },
    location: { hash: '' },
    localStorage: { getItem: (key) => storage.get(key), setItem: (k, v) => storage.set(k, v) },
  });
  return module.exports;
}

test('first launch starts with an empty profile', () => {
  const { state, space, current, visibleTabs } = model();
  assert.equal(visibleTabs().length, 0);
  assert.equal(space().tabs.length, 1);
  assert.equal(current().id, 'home');
  for (const key of ['history', 'queries', 'quick', 'bookmarks', 'closed'])
    assert.equal(state[key].length, 0);
  assert.equal(state.theme, 'north');
  assert.equal(state.layout, 'top');
});

test('closing the last tab keeps an uncounted start page and restores the original tab', () => {
  const { newTab, current, active, visibleTabs, drop, restore, space, state, parseEntry } = model();
  const initial = active().uid;
  drop(initial);
  assert.equal(active().uid, initial);
  assert.equal(state.closed.length, 0);
  newTab();
  assert.equal(visibleTabs().length, 1);
  const first = active().uid;
  assert.equal(space().tabs.length, 1);
  newTab(parseEntry('vela://settings'));
  assert.equal(current().id, 'settings');
  drop(active().uid);
  drop(first);
  assert.equal(visibleTabs().length, 0);
  assert.equal(current().url, 'vela://start');
  assert.equal(restore(), true);
  assert.equal(active().uid, first);
  assert.equal(space().tabs.length, 1);
});

test('search history only migrates supported engine searches and keeps newest unique queries', () => {
  const { searchTerm, rememberQuery, state, engines, parseEntry } = model();
  for (const engine of Object.keys(engines)) {
    state.settings.engine = engine;
    assert.equal(searchTerm(parseEntry('суп из грибов + овощи').url), 'суп из грибов + овощи');
  }
  assert.equal(searchTerm('https://ya.ru/search/touch/?text=Rust+browser'), 'Rust browser');
  for (const ordinary of [
    'https://www.google.com/maps?q=Paris',
    'https://www.youtube.com/watch?v=123',
    'https://news.yandex.ru/search/?text=site',
    'https://example.org/?q=site',
    'invalid',
  ])
    assert.equal(searchTerm(ordinary), null);
  rememberQuery('   Как   приготовить   ');
  rememberQuery('Другое');
  rememberQuery('как приготовить');
  rememberQuery('КАК ПРИГОТОВИТЬ', true);
  rememberQuery('a'.repeat(56) + '.onion');
  assert.deepEqual([...state.queries], ['как приготовить', 'Другое']);
  for (let i = 0; i < 120; i++) rememberQuery('Новый запрос ' + i);
  assert.equal(state.queries.length, 100);
  assert.equal(state.queries[0], 'Новый запрос 119');
});

test('onion services never go to the search engine or a normal renderer', () => {
  const { parseEntry, realPage, onionPage, onionAddress } = model();
  const service = 'a'.repeat(56) + '.onion';
  for (const input of [
    service,
    'https://' + service + '/page',
    '//sub.' + service,
    'bad.onion',
    'example。onion',
  ]) {
    assert.ok(onionAddress(input));
    assert.equal(parseEntry(input), null);
  }
  assert.equal(realPage('http://' + service), null);
  assert.equal(onionPage('bad.onion'), null);
  assert.equal(onionPage(service).url, 'http://' + service + '/');
});

test('address normalization, IDNs, loopback, IPv6 and explicit ports', () => {
  const { parseEntry } = model();
  for (const [q, url] of [
    [' EXAMPLE.com ', 'https://example.com/'],
    ['//example.org/a?b=c#d', 'https://example.org/a?b=c#d'],
    ['пример.рф', 'https://xn--e1afmkfd.xn--p1ai/'],
    ['example.org:8443/demo', 'https://example.org:8443/demo'],
    ['http://example.org:8080', 'http://example.org:8080/'],
    ['localhost:3000/ui', 'http://localhost:3000/ui'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080/'],
    ['[::1]:8000/query', 'http://[::1]:8000/query'],
    ['https://github.com', 'https://github.com/'],
  ])
    assert.equal(parseEntry(q)?.url, url, q);
});

test('refuse unsupported protocols, reserved hosts, embedded credentials and unreasonable input', () => {
  const { parseEntry, realPage } = model();
  for (const q of [
    'file:///tmp/a',
    'javascript:void(0)',
    'javascript:123',
    'ftp://example.org',
    'data:text/html,hello',
    'mailto:test@example.com',
    'about:blank',
    'https://vela.browser./',
    'http://a:b@host.test/',
    'https://username@host.test',
    'https://',
    'x.test:99999',
    'http://localhost:4555/\0x',
    'https://example.org/' + 'ю'.repeat(4000),
    'a'.repeat(16385),
  ]) {
    assert.equal(parseEntry(q), null, q.slice(0, 32));
  }
  assert.equal(realPage('vela://browser/'), null);
  assert.equal(realPage('https://example.org', 'A'.repeat(300)).title.length, 210);
});

test('search uses the selected engine and encodes user text once', () => {
  const { state, parseEntry, engines } = model();
  for (const [engine, [, base]] of Object.entries(engines)) {
    state.settings.engine = engine;
    const q = 'язык Rust + C++ & GTK';
    assert.equal(parseEntry(q).url, base + encodeURIComponent(q));
  }
});

test('closing preserves normal tabs only, tab sets deduplicate URLs in one space', () => {
  const { space, state, page, active, openSet, groups, newTab, drop, restore, privateMode } = model();
  assert.equal(groups.length, 0);
  groups.push({ name: 'Custom', items: ['github', 'rust', 'mdnwebdocs', 'vercel'] });
  openSet(groups[0]);
  const n = space().tabs.length;
  assert.ok(n >= 4);
  openSet(groups[0]);
  assert.equal(space().tabs.length, n);
  newTab(page('youtube'), true);
  assert.equal(privateMode(), true);
  assert.equal(drop(active().uid), false);
  assert.equal(state.closed.length, 0);
  const id = active().uid;
  assert.equal(drop(id), true);
  assert.equal(restore(), true);
  assert.equal(active().uid, id);
  assert.equal(privateMode(), false);
  assert.equal(state.history.length, 0);
});
