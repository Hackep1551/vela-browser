import { planSetup } from './plan.js';
import { $, esc, icon } from './kit.js';
import { calm, animate } from './motion.js';
import { active, current, transientPage, privateMode, state as s } from './model.js';
import { frame, setup, approval, formatReply } from './assistant-render.js';
import {
  providers,
  engines,
  validTool,
  conversation,
  searchUrl,
  externalLink,
  pageExcerpt,
  SITE_DATA,
  resultPair,
} from './assistant-tools.js';

const WAIT = `<span class="ai-dots" aria-hidden="true"><i></i><i></i><i></i></span>`;
const STALE = 'Вкладка или страница изменилась. Действие отменено.';
const MAX_STEPS = 6;

export function createAssistant({ send, schedule, toast, open, back, recall }) {
  const aside = document.createElement('aside');
  aside.id = 'assistant';
  aside.hidden = true;
  aside.setAttribute('aria-label', 'Помощник Vela AI');
  aside.innerHTML = frame();
  $('#frame').append(aside);
  const find = (s) => $(s, aside),
    button = (name) => find('[data-ai="' + name + '"]');
  const chat = find('#ai-chat'),
    config = find('#ai-setup'),
    flow = find('#ai-scroll'),
    log = find('#ai-log'),
    op = find('#ai-operation'),
    field = find('#ai-question'),
    mode = find('#ai-mode-info'),
    handle = find('.ai-resize');
  const tell = (action, data = {}) => send('assistant', { request: { op: action, ...data } });
  const guide = (action, data = {}) => send('guide', { request: { op: action, ...data } });
  let closing = false,
    closeTimer;
  let plan = null,
    planAction = null,
    apiConnection = null;
  let connection = null,
    canRemember = false,
    remembered = false,
    visible = false,
    editing = false,
    search = false;
  const tools = true;
  let serial = 0,
    listing = 0,
    operation = null,
    snapshot = null,
    history = [],
    timer,
    animation,
    width = 0,
    dragging = false,
    expanded = false,
    lastFocus;
  const currentUrl = () => current()?.url || '';
  const hasPage = () =>
    current()?.id !== 'home' &&
    !transientPage(current()) &&
    active()?.live &&
    !active().error &&
    !active().loading &&
    !privateMode() &&
    (!expanded || s.android);
  const samePage = (ref) => ref && hasPage() && ref.id === active().uid && ref.at === currentUrl();
  const ref = () => ({ id: active().uid, at: currentUrl() });
  const counter = () => ++serial;
  const focus = () =>
    requestAnimationFrame(() => {
      if (visible)
        (editing
          ? plan?.info?.active || plan?.info?.welcome || plan?.busy
            ? find('#plan-model, [data-ai="planCancel"], [data-ai="planModels"]')
            : find('#ai-provider')
          : field
        )?.focus({ preventScroll: true });
    });
  const delay = (fn, ms) => {
    clearTimeout(timer);
    const previous = operation;
    timer = setTimeout(() => {
      if (previous && operation === previous) fn();
    }, ms);
  };
  function adjust() {
    const rail = $('#web').offsetLeft;
    const max = Math.min(620, innerWidth - rail - 305);
    expanded = max < 322 || s.android;
    const px = expanded
      ? innerWidth
      : Math.max(322, Math.min(max, width || Math.max(363, Math.min(401, Math.round(innerWidth * 0.29)))));
    if (document.body.style.getPropertyValue('--ai-width') !== px + 'px')
      document.body.style.setProperty('--ai-width', px + 'px');
    aside.classList.toggle('ai-full', expanded);
    handle.setAttribute('aria-valuenow', px);
    handle.setAttribute('aria-valuemin', 322);
    handle.setAttribute('aria-valuemax', Math.max(max, px));
  }
  function sync() {
    if (closing && (privateMode() || document.body.classList.contains('customizing'))) hide();
    if (visible && (privateMode() || document.body.classList.contains('customizing'))) close(false);
    const toggle = $('[data-do="assistant"].ai-tool');
    if (toggle) toggle.setAttribute('aria-expanded', String(visible));
    if (!visible) return;
    adjust();
    if (snapshot && !samePage(snapshot)) snapshot = null;
    const work = operation;
    if (work && ((work.id && work.id !== active().uid) || (work.bound && !samePage(work.bound)))) {
      stop(STALE);
    }
    syncButtons();
  }
  function scroll(force = true) {
    const near = flow.scrollHeight - flow.scrollTop - flow.clientHeight < 100;
    if (force || near)
      requestAnimationFrame(() => {
        if (visible) flow.scrollTop = flow.scrollHeight;
      });
  }
  function add(className, value) {
    const row = document.createElement('div');
    row.className = 'ai-line ' + className;
    if (value !== undefined) row.textContent = value;
    log.append(row);
    find('.ai-start').hidden = true;
    while (log.childElementCount > 100) log.firstElementChild.remove();
    animate(
      row,
      [
        { opacity: 0, transform: 'translateY(4px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      175
    );
    scroll();
    return row;
  }
  function note(value, image = 'Info', error = false) {
    const row = add('ai-note' + (error ? ' ai-problem' : ''));
    row.innerHTML = icon(image, 15) + '<span>' + esc(value) + '</span>';
  }
  function answer(value) {
    if (!value.trim()) return;
    const row = add('ai-reply');
    row.innerHTML = formatReply(value);
  }
  function autoHeight() {
    field.style.height = 'auto';
    field.style.height = Math.min(128, Math.max(48, field.scrollHeight)) + 'px';
  }
  function syncButtons() {
    const busy = !!operation,
      allowTyping = operation?.edit === true;
    field.readOnly = busy && !allowTyping;
    field.placeholder = search ? 'Что найти?' : tools ? 'Что сделать в браузере?' : 'Спросить Vela…';
    button('attach').disabled = busy || search || !hasPage();
    button('summary').disabled = !hasPage();
    button('summary').title = hasPage()
      ? 'Прочитать фрагмент активной страницы'
      : 'Сначала откройте сайт в обычной вкладке';
    for (const key of ['tools', 'search']) find('.ai-tools [data-ai="' + key + '"]').disabled = busy;
    const globe = find('.ai-tools [data-ai="search"]');
    globe.setAttribute('aria-pressed', String(search));
    globe.classList.toggle('ai-available', tools && !search);
    globe.title = search
      ? 'Вернуться к чату'
      : tools
        ? 'Поиск доступен помощнику. Нажмите для прямого поиска.'
        : 'Выбрать поисковую систему';
    globe.setAttribute('aria-label', globe.title);
    find('#ai-engine').disabled = busy;
    button('noSearch').disabled = busy;
    button('tools').setAttribute('aria-pressed', 'true');
    find('#ai-query').hidden = !search;
    const b = button('send');
    if (b.classList.contains('ai-stop') !== busy || !b.dataset.initialized) {
      b.dataset.initialized = '1';
      b.classList.toggle('ai-stop', busy);
      b.innerHTML = icon(busy ? 'Square' : 'ArrowUp', busy ? 14 : 18);
      b.title = busy ? 'Остановить · Esc' : 'Отправить · Enter';
      b.setAttribute('aria-label', busy ? 'Остановить' : 'Отправить');
    }
    b.disabled = !busy && !field.value.trim();
    button('new').disabled = !connection || editing;
    button('settings').disabled = editing;
    mode.hidden = busy;
    const info = search
      ? 'Запрос получит поисковик. Фрагмент для ИИ вы выберете сами.'
      : mode.classList.contains('expanded')
        ? 'Поиск и управление включены. Инструменты позволяют нажимать кнопки, открывать ссылки и читать выбранные фрагменты после подтверждения.'
        : 'Поиск и управление включены. Действия только с вашего согласия.';
    if (mode.textContent !== info) mode.textContent = info;
  }
  function reset() {
    stop();
    history = [];
    log.replaceChildren();
    field.value = '';
    search = false;
    find('.ai-start').hidden = false;
    autoHeight();
    syncButtons();
  }
  function cancelListing() {
    if (listing) tell('cancel');
    listing = 0;
    if (find('#ai-models')) {
      const menu = find('#ai-models');
      menu.hidden = true;
      menu.required = false;
      menu.replaceChildren();
      find('#ai-model').required = true;
      find('#ai-model-help').hidden = true;
      find('#ai-model').hidden = false;
      button('models').disabled = false;
      button('models').textContent = 'Загрузить модели';
    }
  }
  function inputConnection() {
    const provider = find('#ai-provider').value;
    return {
      provider,
      base: provider === 'custom' ? find('#ai-base').value.trim() : providers[provider][1],
      model: find('#ai-model').value.trim(),
      key: find('#ai-key').value.trim(),
    };
  }
  function loadModels() {
    if (!editing || listing) return;
    const connection = inputConnection();
    if (!connection.base || !find('#ai-base').reportValidity() || !find('#ai-key').reportValidity()) return;
    listing = counter();
    find('#ai-error').textContent = '';
    button('models').textContent = 'Запрашиваю…';
    button('models').disabled = true;
    tell('models', { run: listing, connection });
  }
  function gotModels(msg) {
    cancelListing();
    if (!editing || !visible) return;
    const help = find('#ai-model-help');
    help.hidden = false;
    if (msg.error) {
      help.textContent = msg.error;
      return;
    }
    const input = find('#ai-model'),
      menu = find('#ai-models');
    const names = msg.reply.models;
    menu.append(new Option('Выберите модель', ''));
    for (const name of names) menu.append(new Option(name, name));
    menu.append(new Option('Ввести вручную…', ' '));
    menu.value = names.includes(input.value) ? input.value : names.length === 1 ? names[0] : '';
    input.value = menu.value;
    input.hidden = true;
    input.required = false;
    menu.hidden = false;
    menu.required = true;
    menu.onchange = () => {
      if (menu.value === ' ') {
        input.value = '';
        cancelListing();
        input.focus();
        return;
      }
      input.value = menu.value;
    };
    help.textContent = 'Получено моделей — ' + names.length + '. Выберите модель для чата.';
    menu.focus({ preventScroll: true });
    menu.scrollIntoView({ block: 'nearest' });
  }
  function showChat() {
    cancelListing();
    editing = false;
    config.hidden = true;
    config.replaceChildren();
    chat.hidden = false;
    const subscription = connection.provider === 'chatgpt';
    find('#ai-usage').hidden = !subscription;
    const label = subscription ? 'ChatGPT' : providers[connection.provider][0];
    const host = new URL(connection.base).host;
    const n = connection.provider === 'custom' ? host : label;
    const chip = find('#ai-model-chip');
    chip.innerHTML = `<span>${esc(n)} · ${esc(connection.display || connection.model)}</span>${icon('ChevronDown', 13)}`;
    chip.title = 'Подключение · ' + host + ' · ' + connection.model;
    syncButtons();
    autoHeight();
    scroll();
    focus();
  }
  function showSetup() {
    if (operation) stop('Действие остановлено.');
    editing = true;
    chat.hidden = true;
    config.hidden = false;
    if (plan?.info?.active || plan?.busy || plan?.blocked) {
      config.innerHTML =
        '<div id="ai-config">' + planSetup(plan) + '<p id="ai-error" role="alert"></p></div>';
      config.scrollTop = 0;
      focus();
      return;
    }
    config.innerHTML = setup(apiConnection, canRemember, remembered);
    find('.ai-intro').insertAdjacentHTML('afterend', planSetup(plan));
    const provider = find('#ai-provider'),
      base = find('#ai-base'),
      key = find('#ai-key'),
      model = find('#ai-model');
    const describe = () => {
      const custom = provider.value === 'custom';
      find('#ai-custom').hidden = !custom;
      base.disabled = !custom;
      base.required = custom;
      const address = (custom ? base.value : providers[provider.value][1]).trim();
      let dest = '',
        local = false;
      try {
        const u = new URL(address);
        if (u.protocol === 'https:' || u.protocol === 'http:') {
          dest = u.origin;
          local = /^(localhost|127(?:\.\d+){3}|\[::1\])$/.test(u.hostname);
        }
      } catch {}
      const same =
        connection?.provider === provider.value && address.replace(/\/+$/, '') === connection?.base;
      key.placeholder =
        same && connection.hasKey
          ? 'Сохранить прежний ключ'
          : local
            ? 'Необязательно для локальной модели'
            : 'Вставьте ключ провайдера';
      key.required = !(same && connection.hasKey) && !local;
      find('#ai-endpoint').textContent = dest
        ? 'Сервер запросов · ' + dest
        : 'Используйте только доверенный сервер.';
      find('#ai-error').textContent = '';
    };
    describe();
    provider.addEventListener('change', () => {
      cancelListing();
      key.value = '';
      model.value = connection?.provider === provider.value ? connection.model : '';
      describe();
    });
    base.addEventListener('input', () => {
      cancelListing();
      key.value = '';
      describe();
    });
    key.addEventListener('input', cancelListing);
    syncButtons();
    focus();
  }
  function clearSecret() {
    const input = find('#ai-key');
    if (input) input.value = '';
  }
  function toggle(settings = false) {
    if (privateMode()) {
      toast('В приватных вкладках помощник отключён');
      return;
    }
    if (visible && !settings) {
      close();
      return;
    }
    if (!visible) {
      lastFocus = document.activeElement;
      clearTimeout(closeTimer);
      closing = false;
      aside.inert = false;
      visible = true;
      aside.hidden = false;
      document.body.classList.add('ai-open');
      adjust();
      animation?.cancel();
      animation = animate(
        aside,
        [
          { opacity: 0.35, transform: 'translateX(42px)' },
          { opacity: 1, transform: 'translateX(0)' },
        ],
        280
      );
    }
    if (!connection || settings) showSetup();
    else showChat();
    sync();
    schedule();
  }
  function close(restore = true) {
    if (!visible) return;
    if (operation) stop('Запрос остановлен.');
    cancelListing();
    clearSecret();
    visible = false;
    dragging = false;
    aside.inert = true;
    closing = true;
    animation?.cancel();
    if (restore && lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
    if (!restore || calm() || document.hidden) {
      hide();
      return;
    }
    animation = animate(
      aside,
      [
        { opacity: 1, transform: 'translateX(0)' },
        { opacity: 0, transform: 'translateX(35px)' },
      ],
      155
    );
    if (!animation) {
      hide();
      return;
    }
    animation.onfinish = hide;
    closeTimer = setTimeout(hide, 250);
  }
  function hide() {
    if (!closing || visible) return;
    closing = false;
    clearTimeout(closeTimer);
    animation?.cancel();
    aside.hidden = true;
    expanded = false;
    editing = false;
    config.replaceChildren();
    document.body.classList.remove('ai-open', 'ai-sizing');
    schedule();
  }
  function finish() {
    clearTimeout(timer);
    operation = null;
    op.replaceChildren();
    syncButtons();
    scroll();
  }
  function stop(label, failed = false) {
    const work = operation;
    if (work) {
      if (work.stage === 'provider' && history.at(-1)?.role === 'user') history.pop();
      tell('cancel');
      if (work.partial) answer(work.partial);
    }
    guide('cancel');
    snapshot = null;
    finish();
    if (label) note(label, failed ? 'TriangleAlert' : 'CircleMinus', failed);
    if (failed && work?.question && !field.value && !work.direct && !work.manual) {
      field.value = work.question;
      autoHeight();
      syncButtons();
    }
  }
  const fail = (msg) => stop(msg, true);
  function wait(label) {
    op.innerHTML = `<div class="ai-wait" role="status">${WAIT}<span>${esc(label)}</span></div>`;
    syncButtons();
    scroll();
  }
  function ask(properties, action, edit = false) {
    operation.allow = action;
    operation.edit = edit;
    op.innerHTML = approval(properties);
    syncButtons();
    scroll();
    animate(
      op.firstElementChild,
      [
        { opacity: 0, transform: 'translateY(5px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      175
    );
    delay(() => stop('Время подтверждения истекло.'), 120000);
  }
  function run(action) {
    if (!visible || editing || privateMode() || !connection) return;
    if (operation) {
      stop('Запрос остановлен.');
      return;
    }
    const question = field.value.trim();
    if (!question) return;
    if (recall(question)) {
      field.value = '';
      autoHeight();
      syncButtons();
      return;
    }
    const direct = search || action === 'search';
    if (direct) {
      const engine = find('#ai-engine').value,
        url = searchUrl(engine, question);
      if (!url) {
        note('Введите поисковый запрос до 500 знаков без адресов .onion.', 'TriangleAlert', true);
        return;
      }
      operation = { direct: true, question, engine, steps: 0, tools: true };
      find('.ai-start').hidden = true;
      beginNavigation(url, engines[engine][0] + ' · ' + question, true);
      return;
    }
    operation = { question, tools, steps: 0, id: active().uid };
    // An explicit command for the current page starts with the on-device
    // preview. The first model request can already select a target.
    if (hasPage() && /^(?:нажми|кликни|щёлкни|щелкни|click|press)\s/iu.test(question)) {
      operation.manual = true;
      read();
      return;
    }
    startTurn(question);
  }
  function offer(question, excerpt, origin) {
    if (privateMode()) return;
    if (operation) return toast('Сначала завершите текущий запрос');
    if (!visible) toggle();
    if (!connection || editing) return toast('Сначала подключите ИИ');
    field.value = question;
    autoHeight();
    snapshot = null;
    operation = { question, tools: false, steps: 0, stage: 'share', id: active().uid };
    find('.ai-start').hidden = true;
    ask(
      {
        image: 'FileText',
        title: 'Показать фрагмент модели?',
        detail: origin,
        description:
          'Этот текст получит ' + new URL(connection.base).host + '. Проверьте, нет ли личных данных.',
        label: 'Отправить',
        excerpt,
      },
      () => startTurn(question, excerpt, origin)
    );
  }
  function startTurn(question, excerpt, origin) {
    const content = question + (excerpt ? SITE_DATA + excerpt : '');
    if (new TextEncoder().encode(content).length > 60000) {
      fail('Слишком большой фрагмент. Сократите вопрос или выберите другую страницу.');
      return;
    }
    add('ai-user', question);
    history.push({ role: 'user', content });
    if (excerpt) note('Передан фрагмент · ' + (origin || snapshot.origin), 'FileText');
    field.value = '';
    autoHeight();
    search = false;
    operation.edit = false;
    operation.bound = null;
    complete();
  }
  function complete() {
    const w = operation;
    if (!w || privateMode()) return;
    const toolMode = w.tools && w.steps < MAX_STEPS;
    const messages = conversation(history, w.tools);
    if (!messages.length) {
      fail('Диалог стал слишком длинным. Откройте новый чат.');
      return;
    }
    history = messages.slice();
    w.partial = '';
    w.stream = null;
    w.run = counter();
    w.stage = 'provider';
    wait('Жду ответ');
    tell('complete', { run: w.run, messages, tools: toolMode });
    delay(() => fail('Истекло время ожидания ответа.'), 127000);
  }
  function delta(text) {
    const w = operation;
    if (!w.stream) {
      op.replaceChildren();
      w.stream = document.createElement('div');
      w.stream.className = 'ai-line ai-reply ai-stream';
      op.append(w.stream);
    }
    w.partial += text;
    if (!w.frame)
      w.frame = requestAnimationFrame(() => {
        w.frame = 0;
        if (operation !== w || !w.stream) return;
        w.stream.textContent = w.partial;
        scroll(false);
      });
  }
  function result(content, title) {
    const w = operation;
    if (!w?.call) return;
    if (new TextEncoder().encode(content).byteLength > 60000) {
      fail('Фрагмент слишком большой для модели.');
      return;
    }
    history.push(...resultPair(w.call, w.text, content));
    w.steps++;
    w.call = null;
    w.bound = null;
    w.edit = false;
    if (title) note(title, 'Check');
    if (w.steps === MAX_STEPS) note('Выполнено шесть шагов. Запрашиваю итог.', 'Info');
    complete();
  }
  function reply(msg) {
    clearTimeout(timer);
    const w = operation;
    if (msg.error) {
      fail(msg.error);
      return;
    }
    w.stream = null;
    w.partial = '';
    w.stage = 'decide';
    const { text, call } = msg.reply;
    answer(text);
    if (!call) {
      history.push({ role: 'assistant', content: text });
      finish();
      return;
    }
    if (!w.tools || !validTool(call) || w.steps >= MAX_STEPS) {
      fail('Команда не поддерживается или содержит недопустимый адрес.');
      return;
    }
    w.text = text;
    w.call = call;
    propose(call);
  }
  function propose({ name, args }) {
    const w = operation;
    if (name === 'search_web') {
      ask(
        {
          image: 'Search',
          title: 'Искать в интернете?',
          detail: args.query,
          engine: args.engine,
          description: 'Запрос получит выбранный поисковик. Результаты откроются в новой вкладке.',
          label: 'Найти',
        },
        () => {
          const engine = find('#ai-approval-engine').value;
          const url = searchUrl(engine, args.query);
          if (!url) {
            fail('Проверьте поисковый запрос.');
            return;
          }
          w.engine = engine;
          beginNavigation(url, engines[engine][0] + ' · ' + args.query, true);
        }
      );
      return;
    }
    if (name === 'open_url') {
      const url = externalLink(args.url);
      ask(
        {
          image: 'ArrowUpRight',
          title: 'Открыть в новой вкладке?',
          detail: url,
          description: 'Сайт откроется с обычными настройками Vela и данными этого профиля.',
          label: 'Открыть',
        },
        () => beginNavigation(url, new URL(url).host, false)
      );
      return;
    }
    if (!hasPage()) {
      fail(
        'Нужна загруженная страница. Откройте сайт в обычной вкладке и оставьте место для него рядом с чатом.'
      );
      return;
    }
    w.bound = ref();
    w.id = w.bound.id;
    const origin = new URL(currentUrl()).origin;
    if (name === 'read_page') {
      ask(
        {
          image: 'FileText',
          title: 'Прочитать страницу?',
          detail: origin,
          description: 'Сначала Vela покажет фрагмент вам. После этого можно разрешить отправку модели.',
          label: 'Посмотреть',
        },
        read
      );
    } else if (name === 'back') {
      if (!active().back) {
        fail('Нет предыдущей страницы.');
        return;
      }
      ask(
        {
          image: 'ArrowLeft',
          title: 'Вернуться назад?',
          detail: origin,
          description: 'Откроется предыдущая страница этой вкладки.',
          label: 'Назад',
        },
        () => {
          snapshot = null;
          w.bound = null;
          w.stage = 'navigation';
          wait('Возвращаюсь назад');
          const previous = currentUrl();
          back();
          watchNavigation(false, previous);
        }
      );
    } else if (name === 'scroll') {
      const down = args.direction === 'down';
      ask(
        {
          image: down ? 'ArrowDown' : 'ArrowUp',
          title: 'Прокрутить ' + (down ? 'вниз' : 'вверх') + '?',
          detail: origin,
          description: 'Сдвинуть страницу примерно на один экран.',
          label: 'Прокрутить',
        },
        () => drive('scroll', { down, reduce: calm() })
      );
    } else if (name === 'click') {
      const choice = snapshot?.choices.find((c) => c.target === args.target);
      if (!samePage(snapshot) || !choice) {
        if (!w.retriedRead) {
          w.retriedRead = true;
          result(
            'Такого элемента в актуальном фрагменте нет. Сначала вызови read_page. Не угадывай номер.',
            'Запрошено обновление списка элементов'
          );
          return;
        }
        fail('Элемент недоступен. Прокрутите страницу к нужной кнопке и повторите запрос.');
        return;
      }
      const link = choice.kind === 'link';
      const target = link ? origin + ' → ' + choice.origin : origin;
      ask(
        {
          title: link ? 'Перейти по ссылке?' : 'Нажать кнопку?',
          detail: '«' + choice.label + '»',
          description: target + ' · Проверьте действие. На сайте используется ваш обычный профиль.',
          label: link ? 'Перейти' : 'Нажать',
        },
        () => {
          if (!samePage(snapshot)) {
            fail(STALE);
            return;
          }
          drive('preview', { target: choice.target, snapshot: snapshot.snapshot, reduce: calm() });
        }
      );
    }
  }
  function beginNavigation(url, label, extract) {
    const w = operation;
    w.bound = null;
    w.id = null;
    w.stage = 'navigation';
    snapshot = null;
    guide('cancel');
    const id = open(url);
    if (!id) {
      fail('Не удалось открыть новую вкладку. Проверьте адрес и количество вкладок.');
      return;
    }
    w.id = id;
    note(label, extract ? 'Search' : 'ArrowUpRight');
    wait(extract ? 'Открываю результаты' : 'Загружаю страницу');
    watchNavigation(extract);
  }
  function watchNavigation(extract, previous) {
    const w = operation,
      started = Date.now();
    let observed = !previous;
    function check() {
      if (operation !== w) return;
      if (active().uid !== w.id || privateMode()) {
        stop(STALE);
        return;
      }
      if (active().error) {
        fail('Страница не загрузилась. Проверьте соединение.');
        return;
      }
      if (active().loading || currentUrl() !== previous) observed = true;
      if (observed && hasPage()) {
        if (extract) read();
        else result('Страница открыта. Текст ещё не передан.', 'Переход выполнен');
        return;
      }
      if (Date.now() - started > 30000) {
        fail('Не удалось дождаться загрузки страницы.');
        return;
      }
      delay(check, 140);
    }
    delay(check, 250);
  }
  function attach(summary = false) {
    if (operation || !hasPage()) return;
    if (summary || !field.value.trim()) field.value = 'Кратко перескажи страницу и выдели главное.';
    search = false;
    autoHeight();
    operation = { manual: true, steps: 0, tools };
    find('.ai-start').hidden = true;
    read();
  }
  function read() {
    if (!hasPage()) {
      fail('Сначала откройте сайт рядом с чатом.');
      return;
    }
    operation.bound = ref();
    operation.id = active().uid;
    drive('read');
  }
  function drive(action, data = {}) {
    const w = operation;
    if (!samePage(w.bound)) {
      stop(STALE);
      return;
    }
    w.stage = action;
    if (action !== 'commit') w.run = counter();
    wait(
      {
        read: 'Готовлю фрагмент на устройстве',
        scroll: 'Прокручиваю страницу',
        preview: 'Подвожу курсор',
        commit: 'Нажимаю',
      }[action]
    );
    // A click can replace the document before the driver's callback fires.
    if (action === 'scroll') snapshot = null;
    if (action === 'commit') {
      w.bound = null;
      snapshot = null;
    }
    guide(action, { id: w.id, run: w.run, ...data });
    delay(() => fail('Страница не подтвердила действие. Повторного нажатия не будет.'), 10000);
  }
  function guided(msg) {
    const w = operation;
    if (msg.stage === 'error') {
      fail(msg.message);
      return;
    }
    if (msg.stage === 'snapshot' && w.stage === 'read') {
      if (!samePage(w.bound)) {
        stop(STALE);
        return;
      }
      if (!msg.text.trim() && !msg.choices.length) {
        fail('Для этой страницы нет доступного текста.');
        return;
      }
      w.stage = 'share';
      snapshot = { ...w.bound, ...msg };
      const selected = [];
      const excerpt = pageExcerpt(snapshot, w.question || field.value, selected);
      snapshot.choices = selected;
      const dest = new URL(connection.base).host;
      ask(
        {
          image: 'FileText',
          title: 'Показать фрагмент модели?',
          detail: msg.origin,
          description:
            'Проверьте текст и названия элементов. Они будут переданы на ' +
            dest +
            ' только для этого запроса.',
          label: 'Отправить',
          excerpt,
        },
        () => {
          if (!samePage(snapshot)) {
            stop(STALE);
            return;
          }
          if (w.direct || w.manual) {
            const question = w.direct
              ? 'Ответь на запрос «' +
                w.question +
                '» по результатам поиска в ' +
                engines[w.engine][0] +
                '. Укажи источники.'
              : field.value.trim();
            if (!question) {
              fail('Введите вопрос перед отправкой.');
              return;
            }
            startTurn(question, excerpt);
          } else
            result(
              (w.engine ? 'Поиск в ' + engines[w.engine][0] + '\n' : '') + excerpt,
              'Передан фрагмент · ' + msg.origin
            );
        },
        !!w.manual
      );
      return;
    }
    if (msg.stage === 'preview' && w.stage === 'preview') {
      delay(() => drive('commit'), calm() ? 350 : 770);
      return;
    }
    if (msg.stage === 'done') {
      if (w.stage === 'scroll') {
        wait('Прокручиваю страницу');
        delay(() => result('Прокрутка выполнена.', 'Страница прокручена'), calm() ? 40 : 460);
      } else if (w.stage === 'commit') {
        wait('Проверяю переход');
        delay(() => {
          if (msg.navigated || active().loading) watchNavigation(false);
          else if (active().error) fail('После нажатия страница не загрузилась.');
          else result('Элемент получил нажатие. Для проверки прочитайте страницу снова.', 'Элемент нажат');
        }, 480);
      }
    }
  }
  function usePlan(action, props = {}) {
    if (privateMode()) return;
    if (operation) stop('Запрос остановлен.');
    cancelListing();
    clearSecret();
    planAction = action;
    tell('plan', { task: { action, ...props } });
  }
  function handleResponse(msg) {
    switch (msg.kind) {
      case 'aiSuspended':
        cancelListing();
        clearSecret();
        if (operation) stop('Запрос остановлен при сворачивании Vela.');
        break;
      case 'aiPlan':
        plan = msg.plan;
        if (visible) showSetup();
        break;
      case 'aiStatus': {
        const previous = connection;
        const requested = planAction;
        planAction = null;
        plan = msg.plan;
        apiConnection = msg.apiConnection === undefined ? msg.connection : msg.apiConnection;
        connection = msg.connection;
        canRemember = msg.canRemember;
        remembered = msg.remembered;
        clearSecret();
        if (plan?.load) {
          usePlan('check');
          break;
        }
        if (visible) {
          if (
            !msg.planEvent ||
            previous?.provider !== connection?.provider ||
            previous?.model !== connection?.model
          )
            reset();
          if (
            plan?.info?.notice ||
            plan?.info?.welcome ||
            (msg.planEvent && ['models', 'login', 'logout'].includes(requested))
          )
            showSetup();
          else if (connection) showChat();
          else showSetup();
        } else if (plan?.info?.notice && requested === 'logout') toast(plan.info.notice);
        break;
      }
      case 'aiConfigError': {
        const error = find('#ai-error');
        if (error) {
          error.textContent = msg.message;
          if (find('#ai-connect')) find('#ai-connect').disabled = false;
          error.scrollIntoView({ block: 'nearest' });
        } else if (visible) fail(msg.message);
        break;
      }
      case 'aiDelta':
        if (operation?.run === msg.run && operation.stage === 'provider') delta(msg.part);
        break;
      case 'aiEnd':
        if (listing && msg.run === listing) {
          gotModels(msg);
          break;
        }
        if (operation?.run === msg.run && operation.stage === 'provider') reply(msg);
        break;
      case 'guide':
        if (operation?.run === msg.run && ['read', 'preview', 'commit', 'scroll'].includes(operation.stage))
          guided(msg);
        break;
      default:
        return false;
    }
    return true;
  }
  aside.addEventListener('submit', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.target.id !== 'ai-config' || privateMode() || !visible || find('#ai-connect').disabled) return;
    const connection = inputConnection();
    cancelListing();
    find('#ai-error').textContent = '';
    find('#ai-connect').disabled = true;
    tell('configure', { connection, remember: !!find('#ai-remember')?.checked });
    clearSecret();
  });
  aside.addEventListener('click', (event) => {
    const el = event.target.closest('[data-ai]');
    if (!el || el.disabled || !visible || privateMode()) return;
    event.stopPropagation();
    switch (el.dataset.ai) {
      case 'planCheck':
        usePlan('check');
        break;
      case 'planLogin':
        usePlan('login');
        break;
      case 'planOther':
        usePlan('login', { other: true });
        break;
      case 'planCancel':
        usePlan('cancel');
        break;
      case 'planUse':
        usePlan('use', { model: find('#plan-model').value });
        break;
      case 'planApi':
        usePlan('api');
        break;
      case 'planModels':
        usePlan('models');
        break;
      case 'planUsage':
        open('https://chatgpt.com/settings/usage');
        break;
      case 'planForget':
        el.dataset.ai = 'planLogout';
        el.textContent = 'Подтвердить выход из ChatGPT?';
        break;
      case 'planLogout':
        usePlan('logout');
        break;
      case 'close':
        close();
        break;
      case 'new':
        reset();
        focus();
        break;
      case 'settings':
        showSetup();
        break;
      case 'return':
        showChat();
        break;
      case 'forget':
        el.dataset.ai = 'disconnect';
        el.textContent = 'Удалить ключ и чат?';
        break;
      case 'models':
        loadModels();
        break;
      case 'disconnect':
        cancelListing();
        clearSecret();
        tell('disconnect');
        break;
      case 'tools':
      case 'guide':
        if (!operation) {
          search = false;
          if (el.dataset.ai === 'tools') {
            mode.classList.toggle('expanded');
          } else if (!field.value && hasPage()) {
            field.value = 'Нажми на ';
            autoHeight();
          }
          syncButtons();
          focus();
        }
        break;
      case 'search':
      case 'noSearch':
        if (!operation) {
          search = el.dataset.ai === 'search' && (!search || !!el.closest('.ai-ideas'));
          syncButtons();
          focus();
        }
        break;
      case 'summary':
        attach(true);
        break;
      case 'attach':
        attach();
        break;
      case 'send':
        run();
        break;
      case 'allow': {
        const w = operation;
        if (!w?.allow) break;
        if ((w.id && w.id !== active().uid) || (w.bound && !samePage(w.bound))) {
          stop(STALE);
          break;
        }
        const execute = w.allow;
        w.allow = null;
        w.edit = false;
        clearTimeout(timer);
        execute();
        break;
      }
      case 'decline':
        stop('Действие отменено.');
        focus();
        break;
      case 'link': {
        if (operation) break;
        const url = externalLink(el.dataset.url);
        if (url && !open(url)) note('Не удалось открыть ссылку.', 'TriangleAlert', true);
        break;
      }
    }
  });
  field.addEventListener('input', () => {
    autoHeight();
    syncButtons();
  });
  aside.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      if (operation) stop('Действие остановлено.');
      else if (editing && connection) showChat();
      else close();
    } else if (event.target === field && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!operation) run();
    }
  });
  handle.addEventListener('pointerdown', (event) => {
    if (expanded || event.button !== 0) return;
    dragging = true;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('ai-sizing');
  });
  handle.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    width = Math.min(620, Math.max(322, innerWidth - event.clientX));
    adjust();
    schedule();
  });
  handle.addEventListener('lostpointercapture', () => {
    dragging = false;
    document.body.classList.remove('ai-sizing');
  });
  handle.addEventListener('dblclick', () => {
    width = 0;
    adjust();
    schedule();
  });
  handle.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight'].includes(event.key))
      return;
    event.preventDefault();
    event.stopPropagation();
    width = aside.offsetWidth + (event.key === 'ArrowLeft' ? 18 : -18);
    adjust();
    schedule();
  });
  return {
    sync,
    offer,
    handle: handleResponse,
    toggle,
    covers: () => (visible || closing) && expanded && !s.android,
  };
}
