import { $, btn } from './kit.js';
import { state as s, active, current, space, privateMode, visibleTabs } from './model.js';

// On phones, the desktop tab strip is replaced by a thumb-sized switcher.
// All commands still go through the same local shell and typed native protocol.
export function createPhoneUI({ api, ai, wallet, navigation, schedule }) {
  const nav = document.createElement('nav');
  nav.id = 'phone-bar';
  nav.setAttribute('aria-label', 'Навигация Vela');
  nav.innerHTML =
    btn('back', 'ArrowLeft', 'Назад', '', 21) +
    btn('forward', 'ArrowRight', 'Вперёд', '', 21) +
    btn('new', 'Plus', 'Новая вкладка', 'phone-new', 23) +
    '<button type="button" data-do="tabs" aria-label="Все вкладки"><span></span></button>' +
    btn('home', 'House', 'На стартовую', '', 21);
  $('#frame').append(nav);
  const tabs = $('[data-do="tabs"]', nav);
  const back = $('[data-do="back"]', nav),
    forward = $('[data-do="forward"]', nav);
  function sync() {
    const t = active(),
      home = current().id === 'home';
    const count = visibleTabs().length;
    const number = count > 99 ? '99+' : String(count);
    if (tabs.firstChild.textContent !== number) {
      tabs.firstChild.textContent = number;
      tabs.setAttribute('aria-label', 'Все вкладки · ' + count);
    }
    back.disabled = home;
    forward.disabled = home ? t.stack.length < 2 : !t.forward;
    nav.classList.toggle('phone-private', privateMode());
    for (const input of document.querySelectorAll('#urlbar,#query')) {
      input.enterKeyHint = 'go';
      input.setAttribute('autocorrect', 'off');
      input.setAttribute('inputmode', input.id === 'urlbar' ? 'url' : 'search');
    }
  }
  document.addEventListener('focusin', (e) => {
    if (e.target.id === 'urlbar')
      setTimeout(() => {
        if (document.activeElement === e.target) e.target.select();
      }, 30);
  });
  window.__velaBack = () => {
    if ($('#peek:not([hidden])')) api.action('peekClose');
    else if (wallet.covers()) wallet.dismiss();
    else if ($('#modal[open],#drawer[open],#suggestions,#engine-menu') || s.mobile) api.action('dismiss');
    else if (document.body.classList.contains('ai-open')) ai.toggle(false);
    else if (document.activeElement?.matches('input,textarea')) document.activeElement.blur();
    else if (current().id === 'settings') api.closeTab(active().uid);
    else if (current().id !== 'home') navigation('back');
    else if (space().tabs.length > 1 || privateMode()) api.closeTab(active().uid);
    else return false;
    schedule();
    return true;
  };
  return { sync };
}
