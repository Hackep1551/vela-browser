import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const text = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const attach = runInNewContext(text('../android/src/main/assets/extension-storage.js'), {
  clearTimeout,
  setTimeout,
  queueMicrotask,
  TextEncoder,
});

test('mobile storage uses only its own port, accepts callback and promise syntax, and observes changes', async () => {
  const api = { runtime: {} };
  const frames = [];
  const port = {
    postMessage(message) {
      const [call, action, ...args] = JSON.parse(message);
      frames.push([action, ...args]);
      const reply = [call, 'ok'];
      if (action === 'get') reply.push('count', '2', 'nested', '[null,true]', '__proto__', '"safe"');
      if (action === 'set' && args.includes('overQuota')) reply[1] = 'error';
      queueMicrotask(() => port.onmessage({ data: JSON.stringify(reply) }));
    },
  };
  attach(api, port);
  const { local, onChanged } = api.storage;
  assert.equal((await local.get()).__proto__, 'safe');
  assert.deepEqual({ ...(await local.get({ count: 1, theme: 'dark' })) }, { count: 2, theme: 'dark' });
  assert.equal((await new Promise((cb) => local.get('count', cb))).count, 2);
  assert.deepEqual(Array.from(await local.getKeys()), ['count', 'nested', '__proto__']);
  await local.set({ next: [true, 'настройка'] });
  assert.deepEqual(frames.at(-1), ['set', 'next', '[true,"настройка"]']);
  await local.remove(['one', 'two']);
  assert.deepEqual(frames.at(-1), ['remove', 'one', 'two']);
  await local.clear();
  assert.deepEqual(frames.at(-1), ['clear']);
  await assert.rejects(local.set({ overQuota: 'test' }), /quota/);
  const message = await new Promise((cb) =>
    local.set({ overQuota: true }, () => cb(api.runtime.lastError?.message))
  );
  assert.match(message, /quota/);
  assert.equal(api.runtime.lastError, undefined);
  const events = [];
  const listener = (changes, area) => events.push([area, changes.count.oldValue, changes.count.newValue]);
  onChanged.addListener(listener);
  assert.equal(onChanged.hasListener(listener), true);
  const changed = () => port.onmessage({ data: JSON.stringify(['', 'change', 'count', '2', '3']) });
  changed();
  await Promise.resolve();
  onChanged.removeListener(listener);
  changed();
  await Promise.resolve();
  assert.deepEqual(events, [['local', 2, 3]]);
});

test('mobile sync settings stay on the device in a distinct area with scoped change events', async () => {
  const api = { runtime: {} };
  const buckets = { local: new Map(), sync: new Map() };
  const seen = [];
  const port = {
    postMessage(message) {
      const [call, action, ...args] = JSON.parse(message);
      const reply = [call, 'ok'];
      const name = action.startsWith('sync.') ? 'sync' : 'local';
      const op = action.replace(/^sync\./, '');
      const data = buckets[name];
      if (op === 'get') reply.push(...[...data].flat());
      if (op === 'clear') data.clear();
      if (op === 'remove') for (const k of args) data.delete(k);
      if (op === 'set') {
        const [key, value] = args;
        if (name === 'sync' && key.length + value.length > 8192) reply[1] = 'error';
        else {
          const diff = ['', name === 'sync' ? 'sync.change' : 'change', key, data.get(key) ?? null, value];
          data.set(key, value);
          queueMicrotask(() => port.onmessage({ data: JSON.stringify(diff) }));
        }
      }
      queueMicrotask(() => port.onmessage({ data: JSON.stringify(reply) }));
    },
  };
  attach(api, port);
  const { local, sync, onChanged } = api.storage;
  assert.equal(sync.QUOTA_BYTES, 102400);
  assert.equal(sync.QUOTA_BYTES_PER_ITEM, 8192);
  assert.equal(sync.MAX_ITEMS, 512);
  const event = (changes) => seen.push(['sync only', changes.flag.newValue]);
  sync.onChanged.addListener(event);
  assert(!local.onChanged.hasListener(event));
  onChanged.addListener((changes, area) => seen.push([area, changes.flag.newValue]));
  await sync.set({ flag: true });
  await local.set({ flag: false });
  assert.deepEqual(seen, [
    ['sync', true],
    ['sync only', true],
    ['local', false],
  ]);
  assert.deepEqual({ ...(await new Promise((cb) => sync.get({ flag: false }, cb))) }, { flag: true });
  assert.deepEqual({ ...(await local.get()) }, { flag: false });
  assert.equal(await sync.getBytesInUse(), 8);
  await assert.rejects(sync.set({ flag: 'x'.repeat(8192) }), /quota/);
  assert.equal((await sync.get('flag')).flag, true);
  sync.onChanged.removeListener(event);
  await sync.remove('flag');
  assert.equal(await sync.getBytesInUse(), 0);
  await sync.set({ flag: 1 });
  await sync.clear();
  assert.deepEqual(Array.from(await sync.getKeys()), []);
  assert.equal((await local.get('flag')).flag, false);
  assert.equal(seen.filter(([k]) => k === 'sync only').length, 1);
});

test('portable extensions match host, frame and path before running scripts or connecting storage', () => {
  const source = text('../browser/src/extensions/scope.js');
  function run(url, nested = false, matches = ['https://*.example.org/*']) {
    const result = {};
    const world = {
      location: new URL(url),
      document: { readyState: 'complete' },
      window: result,
      top: nested ? {} : result,
      __velaExtensionLocal: {},
      navigator: { language: 'ru' },
      queueMicrotask,
      URL,
      console,
    };
    const install = runInNewContext(source, world);
    const rule = {
      matches,
      exclude_matches: ['https://*.example.org/private*'],
      include_globs: [],
      exclude_globs: [],
      run_at: 'document_end',
      all_frames: false,
    };
    install(
      'test',
      { name: 'Fixture' },
      {},
      {},
      [[rule, '', 'window.name=chrome.runtime.getManifest().name']],
      () => {
        result.attached = true;
      }
    );
    return result;
  }
  for (const url of ['https://example.org/page', 'https://a.example.org:7100/doc?x=1']) {
    assert.deepEqual(run(url), { attached: true, name: 'Fixture' });
  }
  for (const url of [
    'https://example.org.invalid/',
    'https://notexample.org/',
    'https://example.org/private?x=1',
    'http://example.org/',
    'file:///tmp/page',
    'https://vela.browser/',
  ])
    assert.deepEqual(run(url), {});
  assert.deepEqual(run('https://example.org/', true), {});
  for (const url of [
    'https://vela.browser/',
    'https://chromewebstore.google.com/detail/example/',
    'https://chrome.google.com/webstore/detail/example',
  ])
    assert.deepEqual(run(url, false, ['<all_urls>']), {});
  assert.equal(run('https://example.org/', false, ['<all_urls>']).name, 'Fixture');
});
