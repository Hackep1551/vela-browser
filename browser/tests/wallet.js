async function walletCheck({ $, wait, checked, pause, assert, send, click, windows, android }) {
  const master = 'Sample screen test ' + String(97 * 29);
  const offer = () => $('#form-offer:not([hidden]) [data-wallet="proceed"]');
  const action = async (name) => {
    const find = () => $('#wallet[open]:not([aria-busy]) [data-wallet="' + name + '"]');
    await wait(find, 'wallet control ' + name, 13000);
    find().click();
  };
  const submit = async () => {
    await wait(() => $('#wallet[open]:not([aria-busy]) [type=submit]'), 'wallet submit', 8000);
    $('#wallet [type=submit]').click();
  };
  const finished = async (text) => {
    await wait(() => $('#snack.show')?.textContent.includes(text), text, 13000);
    $('#snack')?.classList.remove('show');
    await pause(160);
  };
  const interact = async (step) => {
    await checked('form-' + step);
    await wait(
      () =>
        offer() &&
        $('#form-offer').dataset.key?.includes('|' + step.split('-')[0] + '|') &&
        offer().textContent.includes(step.endsWith('save') ? 'Сохранить' : 'Выбрать'),
      'offer ' + step,
      10000
    );
    offer().click();
  };
  const openManager = async (name) => {
    click('menu');
    click('settings');
    click('passwords');
    assert($('[data-pref=saveCards]')?.checked && $('[data-pref=savePasswords]')?.checked, 'ask by default');
    click(name);
  };
  const ignore = async () => {
    await checked('form-login-save');
    await wait(offer, 'first save offer');
    assert(!$('#wallet[open]'), 'no automatic capture');
    $('#form-offer [data-wallet=dismiss]').click();
    await pause(880);
    assert(!offer() && !$('#wallet[open]'), 'declined offer stays dismissed');
    await checked('form-clear');
  };
  await ignore();
  await interact('login-save');
  await wait(() => $('#wallet [name=repeat]'), 'create vault');
  $('#wallet [name=master]').value = master;
  $('#wallet [name=repeat]').value = master;
  assert(!$('#wallet [name=remember]').checked, 'OS access opt-in');
  if (windows || android) $('#wallet [name=remember]').click();
  await submit();
  await finished('Пароль сохранён');
  await interact('login-fill');
  await action('use-0');
  await finished('Данные подставлены');
  await checked('form-login-filled');
  await interact('card-save');
  await finished('Карта сохранена');
  await interact('card-fill');
  await action('use-0');
  await finished('Данные подставлены');
  await checked('form-card-filled');
  await checked('form-clear');
  await openManager('walletCards');
  await wait(() => $('#wallet .w-row'), 'card visible');
  assert(
    $('#wallet').textContent.includes('0018') && !$('#wallet').textContent.includes('0'.repeat(12)),
    'redacted card'
  );
  await action('logins');
  await action('reveal-0');
  $('#wallet [name=master]').value = 'example of a wrong entry';
  await submit();
  await wait(() => $('#wallet .w-error')?.textContent, 'failed authorization', 12000);
  assert(!$('#wallet-secret') && !$('#wallet [name=master]').value, 'wrong master blocks disclosure');
  $('#wallet [name=master]').value = master;
  await submit();
  await wait(
    () => $('#wallet-secret')?.textContent === 'local fixture ' + String(37 * 43),
    'password reveal',
    12000
  );
  await action('back');
  await wait(() => !$('#wallet-secret'), 'hide password');
  await action('lock');
  await finished('Хранилище заблокировано');
  await openManager('walletLogins');
  if (windows || android) {
    await action('quick');
    await action('forget');
  } else {
    await wait(() => $('#wallet [name=master]'), 'locked again');
    $('#wallet [name=master]').value = master;
    await submit();
  }
  await action('delete-0');
  await action('remove');
  await wait(() => $('#wallet .w-empty'), 'credential removed');
  await action('close');
  assert(
    !JSON.stringify(localStorage).includes(master) &&
      !JSON.stringify(localStorage).includes('local fixture '),
    'no secrets in web storage'
  );
  send('form consent, encrypted save, scoped fill, masked card, master verification and lock ok');
}
