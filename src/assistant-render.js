import { esc, icon, mod } from './kit.js';
import { providers, engines, externalLink } from './assistant-tools.js';

export const tool = (action, image, title) =>
  `<button class="tool" type="button" title="${esc(title)}" aria-label="${esc(title)}" data-ai="${action}">${icon(image, 17)}</button>`;
const option = (key, name, value) =>
  `<option value="${esc(key)}" ${key === value ? 'selected' : ''}>${esc(name)}</option>`;
export const enginePicker = (value = 'duckduckgo', id = 'ai-engine') =>
  `<select id="${id}" aria-label="Поисковая система">${Object.entries(engines)
    .map(([k, [name]]) => option(k, name, value))
    .join('')}</select>`;

// A miniature aurora made from three open arcs is shared by all three skins.
const symbol =
  () => `<div class="ai-aurora" aria-hidden="true"><svg viewBox="0 0 96 72" width="96" height="72">
 <defs><linearGradient id="ai-gradient" x1="0" x2="1" y1="1" y2="0"><stop stop-color="var(--sail-a)"/><stop offset="1" stop-color="var(--sail-b)"/></linearGradient></defs>
 <g fill="none" stroke="url(#ai-gradient)" stroke-linecap="round">
 <path stroke-width="2" d="M17 50 C 0 15 50 3 71 25 S70 74 43 61"/>
 <path stroke-width="5" d="M19 35 C 31 13 59 9 72 28 S60 66 35 58 S16 24 51 12"/>
 <path stroke-width="2" d="M30 58 Q-3 39 38 24 T82 31 Q80 47 52 57 T12 42"/>
 </g><path fill="var(--ink)" d="M48 20 Q50 34 63 36 Q50 38 48 52 Q46 38 33 36 Q46 34 48 20"/>
 </svg></div>`;

export function frame() {
  return `<div class="ai-resize" role="separator" aria-label="Ширина панели" aria-orientation="vertical" tabindex="0"></div>
 <header class="ai-head">
 <span class="ai-brand">${icon('Sparkles', 19)} Vela AI</span>
 ${tool('new', 'SquarePen', 'Новый чат') + tool('settings', 'Settings2', 'Настроить подключение') + tool('close', 'PanelRightClose', 'Закрыть · ' + mod + ' ⇧ A')}
 </header>
 <div id="ai-setup" class="ai-flow" hidden></div>
 <section id="ai-chat" hidden>
  <div class="ai-flow" id="ai-scroll">
    <div class="ai-start">
     ${symbol()}<h2>Чем помочь?</h2><p>Можно обсудить идею, разобраться в статье или найти источники.</p>
     <div class="ai-ideas">
      <button data-ai="summary">${icon('FileText', 17)}Кратко о странице${icon('ArrowUpRight', 15)}</button>
      <button data-ai="search">${icon('Globe', 17)}Найти в интернете${icon('ArrowUpRight', 15)}</button>
      <button data-ai="guide">${icon('MousePointer2', 17)}Поработать с сайтом${icon('ArrowUpRight', 15)}</button>
     </div>
    </div>
    <div id="ai-log" role="log" aria-live="polite" aria-label="Диалог"></div>
    <div id="ai-operation"></div>
  </div>
  <div id="ai-compose">
    <div id="ai-mode-info" hidden></div>
    <div class="ai-compose-box">
      <div id="ai-query" hidden>${icon('Globe', 15)} ${enginePicker()} ${tool('noSearch', 'X', 'К чату')}</div>
      <textarea id="ai-question" rows="2" spellcheck="true" autocomplete="off" maxlength="9000" placeholder="Спросить Vela…" aria-label="Сообщение"></textarea>
      <div class="ai-tools">
       ${tool('attach', 'Paperclip', 'Приложить фрагмент страницы')}
       ${tool('search', 'Globe', 'Выбрать поисковую систему')}
       <button type="button" data-ai="tools" aria-pressed="false" title="Предлагать действия на сайтах">${icon('MousePointer2', 15)}Инструменты</button>
       <button type="button" data-ai="send" aria-label="Отправить" title="Отправить · Enter" disabled>${icon('ArrowUp', 18)}</button>
      </div>
    </div>
    <button data-ai="planUsage" id="ai-usage" hidden>Тариф ChatGPT · Управление лимитами</button>
    <button data-ai="settings" id="ai-model-chip" title="Изменить подключение"></button>
  </div>
 </section>`;
}

export function setup(connection, canRemember, remembered) {
  const current = connection?.provider || 'openai';
  return `<form id="ai-config" autocomplete="off">
 <div class="ai-intro">${connection ? '' : symbol()}
 <h2>${connection ? 'Подключение' : 'Подключите свой ИИ'}</h2>
 <p>${connection ? 'При сохранении начнётся новый чат.' : 'Выберите провайдера и укажите модель из своего кабинета.'}</p></div>
 <label>Провайдер<select id="ai-provider" required>${Object.entries(providers)
   .map(([id, [name]]) => option(id, name, current))
   .join('')}</select></label>
 <label id="ai-custom" hidden>Базовый URL<input id="ai-base" type="url" spellcheck="false" dir="ltr" maxlength="1024" placeholder="https://example.org/v1" value="${esc(connection?.provider === 'custom' ? connection.base : '')}">
 <small>API в формате OpenAI Chat Completions. Для локальной модели подойдёт HTTP на localhost.</small></label>
 <label>API-ключ<input id="ai-key" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" dir="ltr" maxlength="8192" placeholder="Вставьте ключ"></label>
 <small id="ai-endpoint"></small>
 <div class="ai-model-field">
 <div><label for="ai-model">Модель</label><button type="button" data-ai="models" title="Запросить список у выбранного провайдера">Загрузить модели</button></div>
 <select id="ai-models" aria-label="Доступные модели" hidden></select>
 <input id="ai-model" type="text" autocomplete="off" maxlength="180" dir="ltr" spellcheck="false" required value="${esc(connection?.model || '')}" placeholder="Идентификатор модели">
 <small id="ai-model-help" role="status" hidden></small>
 </div>
 ${canRemember ? `<label class="ai-checkbox"><input type="checkbox" id="ai-remember" ${remembered ? 'checked' : ''}><span>Запомнить на этом устройстве<small>Ключ защитит системное хранилище. Без отметки он действует до закрытия Vela.</small></span></label>` : `<small class="ai-life">Ключ хранится в памяти до закрытия Vela.</small>`}
 <p id="ai-error" role="alert"></p>
 <button type="submit" class="ai-yes" id="ai-connect">${connection ? 'Сохранить' : 'Перейти к чату'}${icon('ArrowRight', 17)}</button>
 ${connection ? `<div class="ai-pair"><button type="button" data-ai="return">Отмена</button><button type="button" class="ai-forget" data-ai="forget">Забыть ключ</button></div>` : ''}
 <div class="ai-notice">${icon('LockKeyhole', 14)}<span>Провайдер получает ваши сообщения и одобренные фрагменты страниц. Запросы могут быть платными.</span></div>
 </form>`;
}

export function approval({ image = 'MousePointer2', title, detail, description, label, excerpt, engine }) {
  return `<section class="ai-approval" aria-label="Подтверждение">
 <div>${icon(image, 17)}<strong>${esc(title)}</strong></div>
 ${detail ? `<p class="ai-detail" dir="auto">${esc(detail)}</p>` : ''}
 ${engine ? enginePicker(engine, 'ai-approval-engine') : ''}
 ${excerpt ? `<pre class="ai-excerpt" tabindex="0" dir="auto">${esc(excerpt)}</pre>` : ''}
 <p>${esc(description)}</p>
 <div class="ai-pair"><button data-ai="decline">Отмена</button><button class="ai-yes" data-ai="allow">${esc(label)}</button></div>
 </section>`;
}

export function formatReply(text) {
  // A tiny, escaped subset of Markdown. No HTML, images, auto-loaded URLs or hidden link targets.
  const inline = (s) =>
    s
      .split(
        /(\*\*[^*\n]{1,600}\*\*|\x60[^\x60\n]{1,800}\x60|\[[^\]\n]{1,150}\]\(https:\/\/[^\s)]{1,1800}\))/g
      )
      .map((part) => {
        if (/^\*\*[^*\n]+\*\*$/.test(part)) return '<strong>' + esc(part.slice(2, -2)) + '</strong>';
        if (part.length > 2 && part.startsWith('\x60') && part.endsWith('\x60'))
          return '<code>' + esc(part.slice(1, -1)) + '</code>';
        const link = /^\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)$/.exec(part);
        if (link) {
          const url = externalLink(link[2]);
          if (url)
            return `<button data-ai="link" class="ai-source" data-url="${esc(url)}" title="${esc(url)}">${esc(link[1])} · ${esc(new URL(url).host)} ${icon('ArrowUpRight', 12)}</button>`;
        }
        return esc(part);
      })
      .join('');
  return text
    .split(/\x60\x60\x60/g)
    .map((block, i) =>
      i % 2
        ? '<pre>' + esc(block.replace(/^[\w#+.-]{0,20}\n/, '').trimEnd()) + '</pre>'
        : block
            .split('\n')
            .map((line) =>
              /^#{1,4} /.test(line)
                ? '<strong>' + inline(line.replace(/^#+ /, '')) + '</strong>'
                : inline(line.replace(/^[-*] /, '• '))
            )
            .join('\n')
    )
    .join('');
}
