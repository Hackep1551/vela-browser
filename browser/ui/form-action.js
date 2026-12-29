// The host calls inspect without extracting field contents. A separate, approved
// save or fill operation is bound to this document, form and field revision.
function formAction(options) {
  'use strict';
  if (window !== top || !isSecureContext || location.href !== options.at) return null;
  const ref = window.__velaField;
  if (!ref) return null;
  const field = ref.target,
    form = field.form;
  const role = (el) => el.autocomplete.toLowerCase().trim().split(/\s+/).at(-1);
  const forbidden = (el) =>
    /(?:^|[^a-z])(otp|pin|cvv2?|cvc2?|csc|security.?code|passcode|one.?time|sms|verification)(?:[^a-z]|$)/i.test(
      el.id + ' ' + el.name + ' ' + el.placeholder + ' ' + el.getAttribute('aria-label')
    );
  const visible = (el) => {
    if (
      !el ||
      !el.isConnected ||
      el.disabled ||
      el.readOnly ||
      el.closest('[hidden],[inert],[aria-hidden=true],fieldset[disabled]')
    )
      return false;
    const box = el.getBoundingClientRect();
    if (
      box.width < 14 ||
      box.height < 10 ||
      box.right <= 0 ||
      box.left >= innerWidth ||
      box.bottom <= 0 ||
      box.top >= innerHeight
    )
      return false;
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0)
        return false;
    }
    return true;
  };
  if (!(field instanceof HTMLInputElement) || !visible(field) || forbidden(field)) return null;
  if (
    form &&
    (form.autocomplete === 'off' ||
      new URL(form.action || location.href, location.href).origin !== location.origin)
  )
    return null;
  const card = role(field) === 'cc-number' && ['text', 'tel', 'number'].includes(field.type);
  const login =
    field.type === 'password' &&
    ['', 'current-password', 'new-password'].includes(role(field)) &&
    !!form &&
    (field.maxLength === -1 || field.maxLength > 6);
  if (!card && !login) return null;
  // This check stays in the page. Inspect returns only the offer metadata below.
  const length = field.value.length;
  const save = ref.dirty && length > 0;
  if (save && (card ? length < 12 || length > 32 : length > 4096)) return null;
  if (!save && (length !== 0 || document.activeElement !== field || role(field) === 'new-password'))
    return null;
  const hint = {
    kind: card ? 'card' : 'login',
    save,
    stamp: ref.stamp,
    generation: ref.generation,
    revision: ref.revision,
  };
  if (options.op === 'inspect') return hint;
  if (!options.hint || Object.keys(hint).some((k) => hint[k] !== options.hint[k])) return null;

  // Only fields explicitly labelled for this purpose in the same form qualify.
  const fields = form
    ? Array.from(form.elements).filter(
        (el) =>
          (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) &&
          el.form === form &&
          el.autocomplete !== 'off' &&
          !forbidden(el) &&
          visible(el)
      )
    : [];
  const account =
    login &&
    (fields.find((el) => ['text', 'email', 'tel'].includes(el.type) && role(el) === 'username') ||
      fields.find(
        (el) =>
          el.type === 'email' ||
          (el.type === 'text' && ['login', 'user', 'username', 'email'].includes(el.name.toLowerCase()))
      ));
  const expiryField = (name) =>
    fields.find(
      (el) => role(el) === name && ['text', 'month', 'number', 'tel', 'select-one'].includes(el.type)
    );
  const exp = card && expiryField('cc-exp');
  const mm = card && expiryField('cc-exp-month');
  const yy = card && expiryField('cc-exp-year');
  if (options.op === 'save' && save) {
    if (card) {
      const digits = field.value.replace(/[\s-]/g, '');
      if (!/^\d{12,19}$/.test(digits)) return null;
      let expiry = '';
      const raw = exp?.value?.trim() || '';
      const date = /^(\d{1,2})\s*\/\s*(?:20)?(\d{2})$/.exec(raw);
      const calendar = /^20(\d{2})-(\d{2})$/.exec(raw);
      if (date) expiry = date[1].padStart(2, '0') + '/' + date[2];
      else if (calendar) expiry = calendar[2] + '/' + calendar[1];
      else if (mm && yy && /^\d{1,2}$/.test(mm.value) && /^(?:20)?\d{2}$/.test(yy.value))
        expiry = mm.value.padStart(2, '0') + '/' + yy.value.slice(-2);
      return { kind: 'card', number: digits, expiry };
    }
    if (!account && !role(field)) return null;
    return { kind: 'login', origin: location.origin, username: account?.value || '', password: field.value };
  }
  const item = options.item;
  if (
    options.op !== 'fill' ||
    save ||
    !item ||
    hint.kind !== item.kind ||
    field.value !== '' ||
    location.href !== options.at
  )
    return false;
  const set = (input, text, force = false) => {
    if (!input || !visible(input) || input.form !== form || location.href !== options.at) return false;
    if (!force && input.value && !(input instanceof HTMLSelectElement)) return false;
    if (input instanceof HTMLSelectElement) {
      const match = Array.from(input.options).find((opt) => opt.value === text || opt.text.trim() === text);
      if (!match) return false;
      text = match.value;
    }
    const proto =
      input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  if (login) {
    if (
      item.origin !== location.origin ||
      role(field) === 'new-password' ||
      (account?.value && account.value !== item.username)
    )
      return false;
    if (account && !account.value && item.username) set(account, item.username);
    if (
      field.type !== 'password' ||
      field.form !== form ||
      field.value !== '' ||
      role(field) === 'new-password' ||
      new URL(form.action || location.href, location.href).origin !== location.origin
    )
      return false;
    return set(field, item.password);
  }
  if (role(field) !== 'cc-number' || !set(field, item.number)) return false;
  if (item.expiry && item.expiry.length === 5) {
    const [month, year] = item.expiry.split('/');
    if (exp && role(exp) === 'cc-exp')
      set(
        exp,
        exp.type === 'month'
          ? '20' + year + '-' + month
          : exp.maxLength === 7
            ? month + '/20' + year
            : item.expiry
      );
    if (mm && role(mm) === 'cc-exp-month' && !set(mm, month)) set(mm, String(Number(month)));
    if (yy && role(yy) === 'cc-exp-year' && !set(yy, yy.maxLength === 2 ? year : '20' + year)) set(yy, year);
  }
  return true;
}
