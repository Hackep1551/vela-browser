// Synthetic pages and data only. Native storage and platform prompts are covered by --check.
import { strict as assert } from 'node:assert';
import { chromium, webkit } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const target = pathToFileURL(path.resolve('browser/ui/vela.html')).href;
const failures = [];
const dataKey = 'vela-browser.v1';
mkdirSync('dist/tests', { recursive: true });
const ui = await browser.newPage({
  viewport: { width: 1120, height: 760 },
  locale: 'ru-RU',
  reducedMotion: 'reduce',
});
ui.on('pageerror', (e) => failures.push(e.message));
ui.on('request', (r) => {
  if (/^https?:/.test(r.url())) failures.push('Unexpected network load');
});
ui.setDefaultTimeout(4500);
ui.setDefaultNavigationTimeout(30000);
await ui.addInitScript(() => {
  const rows = [
    { kind: 'login', origin: 'https://example.org', username: 'reader', uid: 'a'.repeat(32) },
    { kind: 'card', last4: '0018', expiry: '03/37', uid: 'b'.repeat(32) },
  ];
  let locked = true,
    created = false;
  const status = () => ({ exists: created, unlocked: !locked, quick: false, cards: 1, logins: 1 });
  window.changes = [];
  window.requests = [];
  window.ipc = {
    postMessage(raw) {
      const { cmd, call, request, ...meta } = JSON.parse(raw);
      const deliver = (m) => queueMicrotask(() => window.__vela(m));
      if (cmd === 'ready') deliver({ kind: 'ready', windows: true, version: '0.7.0', testing: true });
      if (cmd === 'settings') window.changes.push(meta);
      if (cmd !== 'wallet') return;
      window.requests.push(request.op);
      const send = (data) => deliver({ kind: 'wallet', call, data });
      switch (request.op) {
        case 'profiles':
          return send({ rows: [{ label: 'Chrome · Основной', history: true, bookmarks: true }] });
        case 'profile':
          return send({
            bookmarks: request.bookmarks
              ? [
                  { url: 'https://example.org/a', title: 'Sample' },
                  { url: 'https://example.org/a', title: 'Duplicate' },
                  { url: 'file:///forbidden' },
                ]
              : [],
            history: request.history ? [{ url: 'https://example.com/news' }] : [],
          });
        case 'unlock':
          locked = false;
          created = true;
          return send(status());
        case 'lock':
          locked = true;
          return send(status());
        case 'list':
          return send({ count: 1, rows: rows.filter((row) => row.kind === request.kind) });
        case 'reveal':
          return send({ password: 'Sample <a> & fixture' });
        case 'csvPreview':
          return send({ count: 2, duplicates: 1, rejected: 0 });
        case 'csvImport':
          return send({ added: 2 });
        default:
          return send(status());
      }
    },
  };
});
const q = (sel) => ui.locator(sel);
const action = (name) => q(`[data-do="${name}"]:visible`).first().click();
const wallet = (name) => q(`#wallet [data-wallet="${name}"]`).first().click();
const submit = () => q('#wallet button[type=submit]').click();
const profile = () => ui.evaluate((k) => JSON.parse(localStorage.getItem(k)), dataKey);
const settings = async () => {
  await action('menu');
  await action('settings');
};
const record = async (name) => {
  const ok = await ui.evaluate(() => {
    const dialog = document.getElementById('wallet'),
      form = dialog.querySelector('form');
    return (
      dialog.open &&
      dialog.getBoundingClientRect().left >= 0 &&
      dialog.clientWidth >= form.scrollWidth - 1 &&
      dialog.getBoundingClientRect().bottom <= innerHeight + 1
    );
  });
  assert.ok(ok, 'dialog fits ' + name);
  await ui.screenshot({ path: 'dist/tests/wallet-' + name + '.png' });
};
const fixture = {
  name: 'sample.csv',
  mimeType: 'text/csv',
  buffer: Buffer.from('url,username,password\nhttps://example.org,reader,temporary example'),
};
try {
  await ui.goto(target);
  await settings();
  await action('passwords');
  assert.deepEqual(await ui.evaluate(() => changes.at(-1)), { passwords: true, cards: true });
  await q('#drawer [data-pref=saveCards]').click();
  assert.deepEqual(await ui.evaluate(() => changes.at(-1)), { passwords: true, cards: false });
  await ui.waitForTimeout(260);
  await ui.reload();
  await settings();
  await action('passwords');
  assert.deepEqual(await ui.evaluate(() => changes.at(-1)), { passwords: true, cards: false });
  await q('#drawer [data-pref=saveCards]').click();
  await action('walletLogins');
  await q('#wallet input[name=master]').waitFor();
  await record('setup');
  assert.ok(!(await q('#wallet input[name=remember]').isChecked()));
  await q('#wallet input[name=master]').fill('only a mock entry');
  await q('#wallet input[name=repeat]').fill('only a mock entry');
  await submit();
  await q('#wallet .w-row').waitFor();
  await record('list');
  await wallet('reveal-0');
  await q('#wallet input[name=master]').fill('only a mock entry');
  await submit();
  assert.equal(await q('#wallet-secret').textContent(), 'Sample <a> & fixture');
  assert.equal(await q('#wallet-secret a').count(), 0);
  await ui.evaluate(() => window.dispatchEvent(new Event('blur')));
  await q('#wallet').waitFor({ state: 'hidden' });
  assert.equal(await q('#wallet-secret').count(), 0);
  await settings();
  await action('importData');
  await record('import');
  assert.ok(!(await ui.evaluate(() => requests)).includes('profiles'));
  await wallet('profiles');
  await wallet('0');
  assert.ok(!(await q('#wallet input[name=history]').isChecked()));
  await q('#wallet input[name=history]').click();
  await submit();
  await q('#wallet [data-wallet=apply]').waitFor();
  assert.equal((await profile()).bookmarks.length, 0);
  await record('preview');
  await wallet('apply');
  const data = await profile();
  assert.deepEqual(
    data.bookmarks.map((p) => p.url),
    ['https://example.org/a']
  );
  assert.equal(data.history[0].url, 'https://example.com/news');
  await wallet('back');
  const files = q('#wallet input[type=file]');
  await files.setInputFiles({
    name: 'bookmarks.html',
    mimeType: 'text/html',
    buffer: Buffer.from(
      '<!DOCTYPE NETSCAPE-Bookmark-file-1><dl><dt><a href="https://example.com/b">Useful &amp; safe</a></dt><dt><a href="javascript:alert(1)">X</a></dt><a href="https://a:b@example.org">X</a><img src="https://forbidden.invalid"><script>window.leaked=true</script></dl>'
    ),
  });
  await wallet('apply');
  assert.equal((await profile()).bookmarks.length, 2);
  assert.equal((await profile()).bookmarks[1].title, 'Useful & safe');
  assert.equal(await ui.evaluate(() => window.leaked), undefined);
  await wallet('back');
  await files.setInputFiles({
    name: 'bookmarks.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        roots: {
          bookmark_bar: {
            children: [
              { type: 'url', url: 'https://example.com/c' },
              { type: 'url', url: 'https://example.com/b' },
            ],
          },
        },
      })
    ),
  });
  await wallet('apply');
  assert.equal((await profile()).bookmarks.length, 3);
  await wallet('back');
  await wallet('csv');
  await files.setInputFiles(fixture);
  await q('#wallet [data-wallet=import]').waitFor();
  assert.ok(!(await ui.evaluate(() => requests.includes('csvImport'))));
  await ui.keyboard.press('Escape');
  assert.ok(await ui.evaluate(() => requests.includes('cancelImport')));
  assert.doesNotMatch(
    await ui.evaluate(() => JSON.stringify(localStorage)),
    /temporary example|only a mock entry|Sample <a>|reader/
  );
  await ui.waitForTimeout(300);
  await ui.evaluate((k) => {
    const data = JSON.parse(localStorage.getItem(k));
    data.bookmarks = Array.from({ length: 6000 }, (_, i) => ({
      url: 'https://fixture.invalid/' + i,
      title: 'Страница №' + i,
    }));
    data.history = data.bookmarks.slice(0, 1200);
    localStorage.setItem(k, JSON.stringify(data));
  }, dataKey);
  await ui.reload();
  for (const [kind, index, remove] of [
    ['bookmarks', 5999, 'delsaved'],
    ['history', 1199, 'delhistory'],
  ]) {
    await action('menu');
    await q('#drawer [data-do="' + kind + '"]').click();
    await q('#library-filter').waitFor();
    assert.equal(await q('#library-results .listing').count(), 80);
    await action('pageList:1');
    assert.match(await q('.library-nav').innerText(), /81–160/);
    await q('#library-filter').fill('№' + index);
    assert.equal(await q('#library-results .listing').count(), 1);
    await action(remove + ':' + index);
    assert.match(await q('#library-results').innerText(), /Ничего не найдено/);
    await ui.waitForTimeout(340);
    const result = (await profile())[kind];
    assert.equal(result.length, index);
    assert.ok(!result.some((v) => v.url === 'https://fixture.invalid/' + index));
    await ui.keyboard.press('Escape');
    if (await q('#drawer').isVisible()) await ui.keyboard.press('Escape');
  }
  for (const [width, height, theme] of [
    [360, 640, 'dawn'],
    [390, 844, 'north'],
    [540, 440, 'orbit'],
  ]) {
    await ui.setViewportSize({ width, height });
    await ui.goto('about:blank');
    await ui.goto(target + '#' + theme);
    await settings();
    await action('importData');
    await record(theme + '-file');
    await wallet('csv');
    await q('#wallet input[name=master]').waitFor();
    await record(theme + '-master');
    await ui.keyboard.press('Escape');
  }
  const guest = await browser.newPage({ viewport: { width: 720, height: 640 } });
  guest.setDefaultTimeout(4200);
  guest.on('pageerror', (e) => failures.push(e.message));
  const actionCode = readFileSync('browser/ui/form-action.js', 'utf8');
  const watchCode = readFileSync('browser/ui/form-watch.js', 'utf8');
  await guest.addInitScript(`(${watchCode})(false,(${actionCode}))`);
  const fieldAction = (op, args = {}) =>
    op === 'inspect'
      ? guest.evaluate((at) => window.__velaField?.inspect(at) ?? null, guest.url())
      : guest.evaluate(`(${actionCode})(${JSON.stringify({ op, at: guest.url(), ...args })})`);
  await guest.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<form><input autocomplete="username"><input id="secret" type="password" autocomplete="current-password"><input id="code" type="password" autocomplete="one-time-code"><input id="card" autocomplete="cc-number"><input autocomplete="cc-exp"><input id="cvv" type="password" autocomplete="cc-csc"></form>',
    })
  );
  await guest.goto('https://fixture.invalid/checkout');
  assert.equal(await fieldAction('inspect'), null);
  await guest.click('#secret');
  assert.equal(await guest.evaluate(() => window.__velaField?.inspect('https://other.invalid/')), null);
  const empty = await fieldAction('inspect');
  assert.equal(empty.save, false);
  assert.equal(
    await fieldAction('fill', {
      hint: empty,
      item: { kind: 'login', origin: 'https://other.invalid', username: 'reader', password: 'X' },
    }),
    false
  );
  await guest.keyboard.type('Example secret');
  const hint = await fieldAction('inspect');
  assert.equal(hint.save, true);
  assert.doesNotMatch(JSON.stringify(hint), /Example secret|password|username/);
  await guest.keyboard.type('X');
  assert.equal(await fieldAction('save', { hint }), null);
  for (const field of ['#cvv', '#code']) {
    await guest.click(field);
    await guest.keyboard.type('12345678');
    assert.equal(await fieldAction('inspect'), null);
  }
  await guest.click('#card');
  await guest.keyboard.type('0'.repeat(14) + '18');
  const card = await fieldAction('inspect');
  assert.equal(card.kind, 'card');
  assert.deepEqual(Object.keys(await fieldAction('save', { hint: card })).sort(), [
    'expiry',
    'kind',
    'number',
  ]);
  await guest.evaluate(() => (document.querySelector('form').action = 'https://other.invalid'));
  assert.equal(await fieldAction('inspect'), null);
  await guest.goto('http://fixture.invalid/signin');
  await guest.click('#secret');
  await guest.keyboard.type('Example secret');
  assert.equal(await fieldAction('inspect'), null);
  assert.deepEqual(failures, []);
  console.log('Wallet · consent, master verification, transfers, file safety, form revision and privacy OK');
} finally {
  await browser.close();
}
