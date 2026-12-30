// Optional, network-dependent test. Requires --features ui-test and
// --check-store, a disposable profile and live public listings.
async function storeCheck({
  windows,
  $,
  assert,
  click,
  btn,
  checked,
  enter,
  wait,
  pause,
  send,
  complete,
  dismiss,
}) {
  const id = 'kffmcdlcefbapiokmjokpgjfaclfkbbi';
  const listing = 'https://chromewebstore.google.com/detail/dark-theme-for-hackernews/' + id;
  const url = () => $('#urlbar')?.value || '';
  const manager = async () => {
    await wait(() => btn('menu'), 'browser menu');
    click('menu');
    await wait(() => btn('extensions'), 'extensions menu entry');
    click('extensions');
  };
  await manager();
  await wait(() => btn('extStore'), 'open store');
  assert($('#ext-quick').checked, 'quick mode');
  if (windows) click('extStore');
  else enter(listing, '#ext-search');
  const consent = () => url().startsWith('https://consent.google.com/');
  const settle = async (condition, label) => {
    await wait(() => (consent() && !$('.load-line.running')) || condition(), label, 30000);
    await pause(450);
    if (consent()) {
      await wait(() => !$('.load-line.running'), 'consent loaded', 16000);
      await pause(520);
      await checked('store-consent');
      await wait(condition, label + ' after consent', 28000);
    }
  };
  if (windows) {
    await settle(
      () =>
        url().startsWith('https://chromewebstore.google.com/') &&
        $('.tab.selected .tabselect')?.title !== 'chromewebstore.google.com' &&
        !$('.load-line.running'),
      'store catalog'
    );
    send('store catalog loaded');
    enter(listing);
  }
  await settle(() => btn('extStoreAdd:' + id) || $('#store-offer [role=alert]'), 'verified package');
  assert(!$('#store-offer [role=alert]'), $('#store-offer')?.innerText);
  assert($('.store-grants').innerText.includes('news.ycombinator.com'), 'site permissions');
  assert(
    $('#web').offsetTop >= $('#store-offer').offsetTop + $('#store-offer').offsetHeight - 1,
    'store geometry'
  );
  await pause(550);
  click('extStoreAdd:' + id);
  await wait(
    () => $('#store-offer')?.textContent.includes('Установлено') || $('#snack.show'),
    'one click',
    11000
  );
  await pause(260);
  assert($('#store-offer')?.textContent.includes('Установлено'), $('#snack')?.textContent || 'store install');
  send('one click installed signed package');
  enter('https://news.ycombinator.com/');
  await complete('Hacker News');
  await pause(450);
  await checked('store-css');
  await manager();
  await wait(() => $('.extension-entry'), 'installed extension entry');
  const row = $('.extension-entry');
  assert(row.innerText.includes('Chrome Web Store'), 'verified source');
  const key = row.dataset.extension;
  click('extRemove:' + key);
  click('extDelete:' + key);
  await wait(() => $('#ext-package') && !$('.extension-entry'), 'store extension removed');
  await dismiss();
  send('store CSS and removal verified');
  if (!windows) return;

  // Exercise a package with a real MV3 worker, all-site privileges, i18n
  // and a popup in the same disposable WebView2 profile.
  const reader = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';
  await manager();
  await wait(() => $('#ext-search'), 'store search');
  enter('https://chromewebstore.google.com/detail/dark-reader/' + reader, '#ext-search');
  await settle(() => btn('extStoreAdd:' + reader) || $('#store-offer [role=alert]'), 'signed worker package');
  assert(!$('#store-offer [role=alert]'), $('#store-offer')?.innerText);
  assert($('.store-grants').innerText.includes('Фоновый процесс'), 'worker visible');
  click('extStoreMore');
  await wait(() => btn('extConfirm:' + reader), 'store detail review');
  assert($('.extension-preview').innerText.includes('storage'), 'storage visible');
  click('extConfirm:' + reader);
  await wait(() => $('.extension-entry') || $('.extension-warning'), 'worker installed', 14000);
  assert(!$('.extension-warning'), $('.extension-warning')?.textContent);
  const installed = $('.extension-entry');
  assert(installed.querySelector('[aria-checked=true]'), 'worker enabled');
  assert(installed.querySelector('[data-do^="extOpen:"]'), 'worker popup');
  send('signed worker enabled');
  const workerId = installed.dataset.extension;
  click('extRemove:' + workerId);
  click('extDelete:' + workerId);
  await wait(() => $('#ext-search') && !$('.extension-entry'), 'worker removed', 14000);
  send('worker removed');
}
