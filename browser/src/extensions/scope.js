// Compiled into an ordinary website's content script by Rust. This scope has
// no reference to Vela's shell, wallet, downloads, or native command channel.
(function (id, manifest, translations, resources, rules, attachStorage) {
  'use strict';
  const { protocol, hostname, pathname, search, href } = location;
  if (
    !['https:', 'http:'].includes(protocol) ||
    hostname === 'vela.browser' ||
    hostname === 'chromewebstore.google.com' ||
    (hostname === 'chrome.google.com' && pathname.startsWith('/webstore'))
  )
    return;
  const glob = (pattern, text) => {
    let i = 0,
      j = 0,
      last = -1,
      retry = 0;
    while (j < text.length) {
      if (pattern[i] === '*') {
        last = i++;
        retry = j;
      } else if (pattern[i] === text[j]) {
        i++;
        j++;
      } else if (last >= 0) {
        i = last + 1;
        j = ++retry;
      } else return false;
    }
    while (pattern[i] === '*') i++;
    return i === pattern.length;
  };
  const matches = (pattern) => {
    if (pattern === '<all_urls>') return true;
    const [, scheme, host, path] = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(pattern) || [];
    if (!path || (scheme !== '*' && scheme + ':' !== protocol)) return false;
    const domain = host.toLowerCase();
    if (
      domain !== '*' &&
      domain !== hostname &&
      !(domain.startsWith('*.') && (hostname === domain.slice(2) || hostname.endsWith(domain.slice(1))))
    )
      return false;
    return glob(path, pathname + search);
  };
  const api = {
    runtime: {
      id,
      getManifest: () => JSON.parse(JSON.stringify(manifest)),
      getURL: (path) =>
        Object.prototype.hasOwnProperty.call(resources, String(path).replace(/^\//, ''))
          ? resources[String(path).replace(/^\//, '')]
          : '',
    },
    i18n: {
      getUILanguage: () => navigator.language,
      getMessage: (name, values = []) => {
        if (name === '@@extension_id') return id;
        if (name === '@@ui_locale') return navigator.language;
        const args = Array.isArray(values) ? values : [values];
        return String(translations[String(name).toLowerCase()]?.message || '').replace(
          /\$(\d+)/g,
          (_, n) => args[Number(n) - 1] ?? ''
        );
      },
    },
  };
  const head = (callback) => {
    if (document.documentElement) callback();
    else {
      const observer = new MutationObserver(() => {
        if (document.documentElement) {
          observer.disconnect();
          callback();
        }
      });
      observer.observe(document, { childList: true });
    }
  };
  const compile = Function;
  let storageAttached = false;
  for (const [rule, css, source] of rules) {
    if (!rule.all_frames && top !== window) continue;
    if (!rule.matches.some(matches) || rule.exclude_matches.some(matches)) continue;
    if (rule.include_globs.length && !rule.include_globs.some((p) => glob(p, href))) continue;
    if (rule.exclude_globs.some((p) => glob(p, href))) continue;
    if (attachStorage && !storageAttached && source) {
      if (!globalThis.__velaExtensionLocal) continue;
      attachStorage(api, globalThis.__velaExtensionLocal);
      storageAttached = true;
    }
    if (css)
      head(() => {
        const style = document.createElement('style');
        style.textContent = css;
        (document.head || document.documentElement).append(style);
      });
    const run = () => {
      // Keep source inert until scope matching is complete, including malformed JS.
      try {
        if (source) compile('chrome', 'browser', source).call(globalThis, api, api);
      } catch {
        console.warn('Vela extension script failed', id);
      }
    };
    if (rule.run_at === 'document_start') {
      run();
      continue;
    }
    const schedule = () => (rule.run_at === 'document_idle' ? setTimeout(run, 0) : run());
    if (document.readyState === 'loading')
      document.addEventListener('DOMContentLoaded', schedule, { once: true });
    else schedule();
  }
});
