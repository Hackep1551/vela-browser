// This observer stays inside the document. It neither reads field values nor has
// a message bridge to the host. A test profile can exercise a local fixture.
function watchForms(check, action) {
  'use strict';
  if (window !== top || !isSecureContext) return;
  const fixture = check && location.protocol === 'http:' && location.hostname === '127.0.0.1';
  if (location.protocol !== 'https:' && !fixture) return;
  let target,
    generation = 0,
    revision = 0,
    dirty = false,
    last = 0;
  const stamp = crypto.getRandomValues(new Uint32Array(4)).join('-');
  // The cheap idle path returns null. The native side still verifies every
  // document, ticket and URL again when the user approves an operation.
  const inspect = (at) => action({ op: 'inspect', at });
  const forget = () => {
    target = null;
    dirty = false;
    revision++;
  };
  const track = (event) => {
    if (
      (!event.isTrusted && !(fixture && event.__velaFixture === true)) ||
      !(event.target instanceof HTMLInputElement)
    )
      return;
    const field = event.target;
    if (field.type !== 'password' && !field.autocomplete.split(/\s+/).includes('cc-number')) {
      if (target && field.form !== target.form) forget();
      return;
    }
    if (field !== target) {
      target = field;
      generation++;
      revision++;
      dirty = false;
    }
    if (event.type === 'input') {
      revision++;
      dirty = true;
    }
    last = performance.now();
  };
  addEventListener('focusin', track, true);
  addEventListener('input', track, true);
  addEventListener('pagehide', forget, true);
  addEventListener('submit', forget, true);
  Object.defineProperty(window, '__velaField', {
    get() {
      if (!target || !target.isConnected || performance.now() - last > 120000) return null;
      return { target, stamp, generation, revision, dirty, inspect };
    },
  });
}
