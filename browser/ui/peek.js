// A trusted Alt + primary click requests an ordinary web preview. Guest pages
// still have no IPC access. Native code accepts only an ordinary, sanitized URL.
(() => {
  if (top !== window) return;
  addEventListener(
    'click',
    (event) => {
      if (
        !event.isTrusted ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.button !== 0 ||
        event.defaultPrevented
      )
        return;
      const link = event.composedPath().find((x) => x instanceof HTMLAnchorElement && x.href);
      if (
        !link ||
        link.hasAttribute('download') ||
        link.closest('form,[contenteditable]') ||
        !/^https?:$/.test(link.protocol) ||
        link.username ||
        link.password ||
        link.href.length > 16000
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.open(
        'https://vela.browser/peek?' + encodeURIComponent(link.href),
        '_blank',
        'noopener,noreferrer'
      );
    },
    true
  );
})();
