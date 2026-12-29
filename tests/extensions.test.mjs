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

test('portable extensions match host, frame and path before running scripts or connecting storage', () => {
  const source = text('../browser/src/extensions/scope.js');
  function run(url, nested = false) {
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
      matches: ['https://*.example.org/*'],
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
});
