async function assistantCheck({
  base,
  windows,
  $,
  assert,
  click,
  checked,
  enter,
  wait,
  pause,
  send,
  search,
  localModel,
  localSite,
}) {
  const a = (name) => $('#assistant [data-ai="' + name + '"]');
  const tap = (name) => {
    const button = a(name);
    assert(button && !button.disabled, 'AI missing ' + name);
    button.click();
  };
  const question = (value) => enter(value, '#ai-question');
  const finished = () => !a('send').classList.contains('ai-stop');
  const last = () => $('#ai-log').lastElementChild?.textContent || '';
  const approval = async (text) => {
    await wait(() => a('allow') || finished(), 'AI approval ' + text);
    assert(
      !!a('allow') && $('#ai-operation').textContent.includes(text),
      'AI expected ' + text + ' / ' + last()
    );
  };
  const response = async (text) => {
    await wait(finished, 'AI response ' + text);
    assert(last().includes(text), 'AI expected ' + text + ' / ' + last());
  };
  let cursorCheck,
    seenParts = 0;
  const original = window.__vela;
  window.__vela = (message) => {
    if (message.kind === 'aiDelta') seenParts++;
    if (message.kind === 'guide' && message.stage === 'preview') cursorCheck = checked('cursor');
    original(message);
  };
  click('assistant');
  await wait(() => $('#ai-provider') && $('#web').offsetWidth < innerWidth - 310, 'right panel reserved');
  assert($('#ai-key').type === 'password' && $('#ai-provider').options.length >= 6, 'AI settings');
  const provider = $('#ai-provider');
  provider.value = 'custom';
  provider.dispatchEvent(new Event('change', { bubbles: true }));
  $('#ai-base').value = base + '/v1';
  $('#ai-base').dispatchEvent(new Event('input', { bubbles: true }));
  if (!localModel) $('#ai-key').value = 'Vela-Test-Only';
  tap('models');
  await wait(() => !a('models').disabled, 'local models');
  const models = $('#ai-models');
  assert(
    !models.hidden && (localModel ? models.options.length >= 3 : models.options.length === 4),
    'filtered list of models'
  );
  models.value = localModel ? models.options[1].value : 'vela-local';
  models.dispatchEvent(new Event('change', { bubbles: true }));
  assert($('#ai-model').value === models.value, 'selected model');
  send('AI model discovery ok');
  if (windows && !localModel) $('#ai-remember').checked = true;
  $('#ai-connect').click();
  await wait(() => !$('#ai-chat').hidden || $('#ai-error')?.textContent, 'AI setup');
  assert(!$('#ai-chat').hidden, 'local configuration');
  assert(
    !$('#ai-key') && !$('#assistant').innerHTML.includes('Vela-Test-Only'),
    'clear key after connection'
  );
  if (localModel) {
    // Check transport, context and Cyrillic text separately from factual accuracy.
    question('Запомни число 42. Ответь одним словом «Готово».');
    await wait(finished, 'local generation', 30000);
    assert(!!$('#ai-log .ai-reply') && last().trim().length > 0, 'initial reply from local model');
    question('Какое число я просил запомнить? Ответь только цифрами.');
    await wait(finished, 'second turn', 30000);
    assert(last().includes('42'), 'local model remembered the previous message');
    tap('new');
    question('Переведи на русский язык «Hello, world!». Напиши только перевод.');
    await wait(finished, 'translation', 20000);
    assert(/привет|здравствуй/i.test(last()), 'expected a Russian translation');
    send('AI local generation · context and Russian translation · ' + seenParts + ' streaming updates');
    if (localSite) {
      tap('new');
      tap('close');
      enter(localSite + '/first');
      await wait(
        () => $('.tab.selected .tabselect').title === 'Vela First' && !$('.load-line.running'),
        'local tools fixture'
      );
      click('assistant');
      if (a('tools').getAttribute('aria-pressed') !== 'true') tap('tools');
      $('#ai-question').value =
        'Use the click tool once. The user has selected the button «Показать маршрут» in the attached page. Its numeric target is 1. After clicking, reply briefly.';
      tap('attach');
      await approval('Показать фрагмент');
      tap('allow');
      await wait(() => a('allow') || finished(), 'model decision', 18000);
      if (a('allow') && $('#ai-operation').textContent.includes('Прочитать страницу')) {
        tap('allow');
        await approval('Показать фрагмент');
        tap('allow');
        await wait(() => a('allow') || finished(), 'click decision', 18000);
      }
      assert(
        a('allow') &&
          $('#ai-operation').textContent.includes('Нажать кнопку') &&
          $('#ai-operation').textContent.includes('Показать маршрут'),
        'expected click on the fixture button'
      );
      await checked('unchanged');
      tap('allow');
      await wait(() => cursorCheck || finished(), 'local model cursor');
      assert(cursorCheck, 'local cursor');
      await cursorCheck;
      await wait(() => a('allow') || finished(), 'after model click', 20000);
      await checked('clicked');
      if (!finished()) tap('decline');
      send('AI real tool selected target 1 · confirmed · cursor and click ok');
    }
    return;
  }
  if (search) {
    for (const [engine, domain, term] of [
      ['wikipedia', 'wikipedia.org', 'Rust'],
      ['duckduckgo', 'duckduckgo.com', 'Rust programming language'],
    ]) {
      if ($('#ai-query').hidden) tap('search');
      $('#ai-engine').value = engine;
      question(term);
      await wait(() => a('allow') || finished(), 'external ' + engine, 34000);
      const data = $('.ai-excerpt')?.textContent || '';
      assert(
        a('allow') && data.split('\n')[0].includes(domain) && /Rust/i.test(data) && data.length > 150,
        'real search ' + engine + ' / ' + data.length + ' / ' + last()
      );
      send('Search ' + engine + ' · ' + data.length + ' chars ready for review');
      tap('decline');
    }
    tap('settings');
    tap('forget');
    tap('disconnect');
    await wait(() => !$('#ai-model').value, 'external test teardown');
    return;
  }
  assert(a('tools').getAttribute('aria-pressed') === 'true', 'tools enabled by default');
  tap('tools');
  question('TEST_CHAT');
  await response('Привет, Vela!');
  assert(
    seenParts >= 1 && seenParts <= 3 && !$('#ai-log img') && $('#ai-log strong')?.textContent === 'Проверка',
    'stream and escaped reply'
  );
  question('TEST_BAD_TOOL');
  await response('доступные инструменты');
  question('TEST_SLOW');
  tap('send');
  assert(finished(), 'stop chat');
  send('AI local SSE, escaped text, tools always available and unknown command rejected, cancellation ok');
  tap('new');
  await checked('sensitive');
  tap('attach');
  await response('форма входа');
  await checked('normal');
  $('#ai-question').value = 'TEST_INFO';
  tap('attach');
  await approval('Показать фрагмент');
  const excerpt = $('.ai-excerpt').textContent;
  assert(
    excerpt.includes('Показать маршрут') && !/Vela-42|1234-hidden|invisible-fixture/.test(excerpt),
    'filtered page text'
  );
  tap('allow');
  await response('Фрагмент получен');
  tap('new');
  tap('tools');
  assert($('#ai-engine').options.length === 6, 'search engines');
  question('TEST_SEARCH');
  await approval('Искать в интернете');
  assert($('#ai-approval-engine').value === 'yandex', 'alternative search selection');
  tap('decline');
  assert(finished(), 'decline search');
  question('TEST_SCROLL');
  await approval('Прокрутить вниз');
  tap('allow');
  await response('Прокрутка завершена');
  const read = async () => {
    question('TEST_READ');
    await approval('Прочитать страницу');
    tap('allow');
    await approval('Показать фрагмент');
    tap('allow');
    await approval('Нажать кнопку');
    assert($('#ai-operation').innerText.includes('Показать маршрут'), 'real click target');
  };
  await read();
  tap('decline');
  await checked('unchanged');
  await read();
  await checked('change-choice');
  tap('allow');
  await response('Страница изменилась');
  await checked('unchanged');
  await checked('restore-choice');
  send('AI protected page, previews, search, scroll, rejected and stale clicks ok');
  await read();
  tap('allow');
  await wait(() => cursorCheck || finished(), 'cursor before cancellation');
  assert(cursorCheck, 'cancellable cursor');
  await cursorCheck;
  tap('send');
  await pause(880);
  await checked('unchanged');
  send('AI stop during cursor animation prevented the click');
  cursorCheck = null;
  await read();
  tap('allow');
  await wait(() => cursorCheck || finished(), 'cursor pending');
  assert(cursorCheck, 'cursor preview');
  await cursorCheck;
  await response('Маршрут открыт');
  await checked('clicked');
  assert(
    !/Vela-Test-Only|TEST_CHAT|TEST_READ|TEST_SLOW/.test(JSON.stringify(localStorage)),
    'no key or transcript in localStorage'
  );
  assert(!$('#ai-log').textContent.includes('Unexpected delayed answer'), 'late responses ignored');
  tap('settings');
  assert(!$('#ai-key').value && (!windows || $('#ai-remember').checked), 'credential not returned to UI');
  tap('forget');
  tap('disconnect');
  await wait(() => !$('#ai-model').value, 'disconnect');
  assert(!$('#ai-log').childElementCount, 'conversation forgotten');
  tap('close');
  await wait(() => $('#web').offsetWidth === innerWidth, 'panel closed');
  window.__vela = original;
  send('AI cursor, single click, tool response and forget ok');
  click('reload');
  await wait(
    () => $('.tab.selected .tabselect').title === 'Vela First' && !$('.load-line.running'),
    'reset local page'
  );
  await pause(85);
}
