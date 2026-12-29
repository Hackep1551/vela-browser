function testForm(step) {
  if (window.ipc || location.hostname !== '127.0.0.1') return false;
  const id = 'vela-check-form',
    prev = document.getElementById(id);
  const secret = 'local fixture ' + String(37 * 43),
    number = '0'.repeat(14) + '18';
  if (step === 'form-login-filled')
    return (
      prev?.elements.account.value === 'reader' &&
      prev.elements.secret.value === secret &&
      prev.elements.code.value === ''
    );
  if (step === 'form-card-filled')
    return (
      prev?.elements.number.value === number &&
      prev.elements.expiry.value === '05/37' &&
      prev.elements.code.value === ''
    );
  prev?.remove();
  if (step === 'form-clear') return true;
  const card = step.startsWith('form-card');
  const form = document.createElement('form');
  form.id = id;
  form.style.cssText =
    'position:fixed;inset:8px 6px auto;display:grid;gap:5px;background:white;padding:6px;z-index:99999999';
  form.innerHTML = card
    ? '<input name="number" autocomplete="cc-number"><input name="expiry" autocomplete="cc-exp"><input name="code" autocomplete="cc-csc">'
    : '<input name="account" autocomplete="username"><input name="secret" type="password" autocomplete="current-password"><input name="code" autocomplete="one-time-code">';
  document.body.prepend(form);
  const el = card ? form.elements.number : form.elements.secret;
  el.focus();
  const emit = (type) =>
    el.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { __velaFixture: true }));
  emit('focusin');
  if (step.endsWith('save')) {
    if (card) form.elements.expiry.value = '05/37';
    else form.elements.account.value = 'reader';
    el.value = card ? number : secret;
    emit('input');
  }
  return window.__velaField?.target === el;
}
