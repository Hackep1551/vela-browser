// Loaded only in the extension's offline panel. It has its own web origin and
// no access to browser commands. Only the extension's own storage is shared.
(function (id, manifest, attachStorage) {
  const chrome = window.chrome || (window.chrome = {});
  const root = location.origin + '/';
  const runtime = {
    id,
    getManifest: () => JSON.parse(JSON.stringify(manifest)),
    getURL: (path) => {
      const url = new URL(String(path), root);
      return url.origin === location.origin ? url.href : '';
    },
  };
  Object.defineProperty(chrome, 'runtime', { value: runtime, configurable: true });
  chrome.i18n = { getUILanguage: () => navigator.language };
  if (!manifest.permissions?.includes('storage')) return;
  attachStorage(chrome, window.__velaExtensionLocal);
});
