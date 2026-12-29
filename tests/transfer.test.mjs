import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { runInNewContext } from 'node:vm';

const bundle = await build({ entryPoints: ['src/transfer.js'], write: false, format: 'cjs', bundle: true });
const module = { exports: {} };
runInNewContext(bundle.outputFiles[0].text, {
  module,
  URL,
  btoa,
  LIB: { logos: { notion: [''], spotify: [''] }, symbols: {} },
  document: { body: { dataset: { theme: 'north', entry: 'main' } } },
  navigator: { platform: 'Linux' },
  location: { hash: '' },
  localStorage: {
    getItem() {
      return null;
    },
  },
});
const { applyImport, planImport, readPageFile, uploadCSV, limits } = module.exports;
const entry = (i) => ({ url: 'https://example.org/' + i, title: 'Тест №' + i });
test('preview respects existing items, per-list limits and rejected URL schemes', () => {
  const profile = {
    bookmarks: Array.from({ length: limits.bookmarks - 1 }, (_, i) => entry(i)),
    history: [],
  };
  const fresh = entry(30000);
  const plan = planImport(
    {
      bookmarks: [
        entry(0),
        fresh,
        fresh,
        entry(40000),
        { url: 'javascript:alert(1)' },
        { url: 'https://user@example.org/' },
      ],
      history: [fresh],
    },
    profile
  );
  assert.equal(plan.skipped, 4);
  assert.equal(plan.overflow, 1);
  assert.equal(plan.bookmarks.length, 1);
  assert.equal(plan.history.length, 1);
  assert.equal(profile.history.length, 0);
  let writes = 0;
  applyImport(plan, profile, () => ++writes);
  assert.equal(writes, 1);
  assert.equal(profile.bookmarks.length, limits.bookmarks);
  assert.equal(profile.history[0].time, 'Импорт');
  assert.throws(() => applyImport(plan, profile, () => ++writes), /изменился/);
  assert.equal(writes, 1);
});
test('storage error restores original bookmarks and history together', () => {
  const bookmarks = [entry(1)],
    history = [entry(2)],
    profile = { bookmarks, history };
  const plan = planImport({ bookmarks: [entry(3)], history: [entry(4)] }, profile);
  assert.throws(
    () =>
      applyImport(plan, profile, () => {
        throw new Error('quota');
      }),
    /без изменений/
  );
  assert.equal(profile.bookmarks, bookmarks);
  assert.equal(profile.history, history);
  assert.equal(bookmarks.length, 1);
  assert.equal(history.length, 1);
});
test('bookmarks and history exports handle nested folders and unsafe content', async () => {
  const parse = (obj) => readPageFile(new Blob([JSON.stringify(obj)]));
  const firefox = await parse({
    children: [{ children: [{ uri: 'https://example.org/', title: 'Сайт' }, { uri: 'file:///local' }] }],
  });
  const preview = planImport(firefox, { bookmarks: [], history: [] });
  assert.equal(preview.bookmarks[0].title, 'Сайт');
  assert.equal(preview.skipped, 1);
  const chromium = await parse({ 'Browser History': [entry(5)] });
  assert.equal(chromium.history[0].url, entry(5).url);
  await assert.rejects(parse({}), /HTML/);
  await assert.rejects(readPageFile({ size: 17 * 1024 * 1024 }), /большой/);
});
test('CSV transport keeps UTF-8 byte boundaries and never commits on its own', async () => {
  const bytes = new Blob(['url,username,password\nhttps://example.org/', 'я'.repeat(66000)]);
  const calls = [],
    parts = [];
  await uploadCSV(bytes, (op, p) => {
    calls.push(op);
    if (p) parts.push(Buffer.from(p.data, 'base64'));
  });
  assert.deepEqual(calls, ['csvBegin', 'csvPart', 'csvPart', 'csvPart', 'csvPreview']);
  assert.equal(Buffer.concat(parts).toString(), await bytes.text());
  await assert.rejects(
    uploadCSV({ size: 11 * 1024 * 1024 }, () => assert.fail()),
    /10 МБ/
  );
});
