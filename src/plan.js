import { esc, icon } from './kit.js';
const button = (name, label, klass = 'ai-plan-link') =>
  '<button type="button" class="' + klass + '" data-ai="' + name + '">' + esc(label) + '</button>';
const sign = () => button('planLogin', 'Continue with ChatGPT', 'ai-plan-login');
export function planSetup(plan) {
  const info = plan?.info || {};
  const warning = info.notice ? '<p role="alert" class="ai-plan-alert">' + esc(info.notice) + '</p>' : '';
  if (plan?.busy)
    return (
      '<div class="ai-plan-wait">' +
      icon('Clock3', 19) +
      '<span>' +
      (plan.signing ? 'Завершите вход в системном браузере' : 'Проверяю подключение к ChatGPT…') +
      '</span></div>' +
      (plan.signing ? button('planCancel', 'Отменить вход') : '')
    );
  if (plan?.blocked)
    return (
      '<section class="ai-plan-off">' +
      warning +
      '<small>Запрос остановлен. Оплата через API-ключ автоматически не включится.</small>' +
      button('planCheck', 'Проверить ещё раз') +
      button('planApi', 'Переключиться на API-ключ') +
      '</section>'
    );
  if (!info.connected)
    return (
      '<section class="ai-plan-off">' +
      warning +
      sign() +
      '<small>Используйте лимиты своего тарифа ChatGPT, если аккаунт поддерживает эту возможность. Вход на каждом устройстве отдельно.</small>' +
      (info.registered ? button('planOther', 'Другой аккаунт ChatGPT') : '') +
      '<div class="ai-or">или через провайдера</div></section>'
    );
  const choices = info.models?.length ? info.models : info.selected?.slug ? [info.selected] : [];
  return (
    '<section class="ai-plan-card">' +
    '<div class="ai-plan-address">' +
    icon('CircleCheck', 18) +
    '<span>ChatGPT' +
    (info.email ? '<small dir="auto">' + esc(info.email) + '</small>' : '') +
    '</span></div>' +
    warning +
    (info.welcome
      ? '<section class="plan-welcome" role="dialog" aria-labelledby="plan-caption"><h3 id="plan-caption">Использовать тариф ChatGPT?</h3><p>Запросы Vela AI будут расходовать доступные лимиты или кредиты вашего аккаунта. Вы можете управлять ими в настройках ChatGPT.</p></section>'
      : '') +
    (choices.length
      ? '<label>Модель ChatGPT<select id="plan-model">' +
        choices
          .map(
            (m) =>
              '<option value="' +
              esc(m.slug) +
              '" ' +
              (m.slug === info.selected?.slug ? 'selected' : '') +
              '>' +
              esc(m.label) +
              '</option>'
          )
          .join('') +
        '</select></label>'
      : '') +
    (choices.length
      ? button('planUse', info.active ? 'Сохранить модель' : 'Использовать тариф ChatGPT', 'ai-yes')
      : '') +
    '<div class="ai-plan-links">' +
    button('planModels', 'Обновить модели') +
    button('planUsage', 'Лимиты ChatGPT') +
    '</div>' +
    (warning ? sign() : '') +
    (info.active
      ? button('planApi', 'Переключиться на API-ключ') + button('return', 'Вернуться к чату')
      : '') +
    button('planForget', 'Выйти из ChatGPT', 'ai-plan-link ai-forget') +
    '</section>'
  );
}
