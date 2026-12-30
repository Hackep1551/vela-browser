async function extensionCheck({
  base,
  windows,
  $,
  assert,
  click,
  btn,
  checked,
  enter,
  wait,
  pause,
  send,
  complete,
  dismiss,
  selected,
}) {
  const panel = async () => {
    click('extensions');
    await wait(() => $('#ext-package') || $('.extension-warning'), 'extension manager');
    assert(!$('.extension-warning'), $('.extension-warning')?.textContent);
  };
  const idle = async (selector, label) => {
    await wait(() => $(selector) || $('.extension-warning'), label);
    assert(!$('.extension-warning'), $('.extension-warning')?.textContent);
  };
  await panel();
  click('extSample');
  await idle('.extension-preview', 'preview reading');
  assert(!$('.extension-entry'), 'approval required');
  click('extCancel');
  await idle('#ext-package', 'cancel');
  assert(!$('.extension-entry'), 'no install after cancellation');
  const manifest = {
    manifest_version: 3,
    name: 'Vela fixture <test>',
    version: '1.0',
    content_scripts: [
      {
        matches: ['http://127.0.0.1/*'],
        exclude_matches: ['http://127.0.0.1/third'],
        js: ['fixture.js'],
        css: ['fixture.css'],
        run_at: 'document_end',
      },
    ],
  };
  if (windows) {
    manifest.action = { default_popup: 'panel.html' };
    manifest.background = { service_worker: 'worker.js' };
    manifest.permissions = ['storage'];
  }
  const source = {
    'manifest.json': JSON.stringify(manifest),
    'fixture.js':
      "if(chrome.runtime.getManifest().version==='1.0')document.documentElement.dataset.velaExample='installed';",
    'fixture.css': 'body{--vela-check:ok!important}',
    'panel.html': '<!doctype html><meta charset=utf-8><title>Panel</title><body>Panel fixture</body>',
  };
  if (windows) {
    source['worker.js'] =
      "chrome.runtime.onMessage.addListener((data, sender, respond)=>{chrome.storage.local.set({probe:data},()=>chrome.storage.local.get('probe',v=>respond(v.probe)));return true});";
    source['fixture.js'] =
      "document.documentElement.dataset.velaInjected='yes';chrome.runtime.sendMessage('installed',v=>{document.documentElement.dataset.velaExample=v});";
  }
  const transfer = new DataTransfer();
  for (const [name, text] of Object.entries(source)) transfer.items.add(new File([text], name));
  const input = $('#ext-folder');
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await idle('.extension-preview', 'package preview');
  assert(
    !$('.extension-preview test') && $('.extension-preview').textContent.includes('<test>'),
    'escaped name'
  );
  assert($('.extension-preview').textContent.includes('127.0.0.1'), 'host access visible');
  $('.extension-preview .primary').click();
  await idle('.extension-entry', 'native registration');
  const id = $('.extension-entry').dataset.extension;
  const enabled = () => $('.extension-entry [role="switch"]')?.getAttribute('aria-checked') === 'true';
  assert(enabled(), 'added and enabled');
  send('extension installed with explicit approval');
  if (windows) {
    click('extPin:' + id);
    assert(btn('extOpen:' + id), 'pin extension');
    click('extOpen:' + id);
    await idle('.extension-entry', 'show popup');
    await checked('extension-window', 3500);
    send('popup uses extension context without IPC');
  }
  await dismiss();
  enter(base + '/first');
  await complete('Vela First');
  const running = async () => {
    // WebView2 starts a service worker asynchronously. Test the injected
    // code and the actual worker reply separately, without reloading.
    if (windows) await checked('extension-injected', 3500);
    await checked('extension-enabled', 3500);
  };
  await running();
  enter(base + '/third');
  await complete('Vela Third');
  await pause(250);
  await checked('extension-absent');
  send('script, style and exclude_matches verified');
  click('privacy');
  click('private');
  const secret = selected();
  assert(!btn('extensions'), 'private tools hidden');
  enter(base + '/private');
  await complete('Private empty');
  await pause(220);
  await checked('extension-absent');
  click('close:' + secret);
  await complete('Vela Third');
  send('extension absent in private profile');
  await panel();
  click('extToggle:' + id);
  await idle('.extension-entry', 'disable');
  assert(!enabled(), 'disabled');
  await dismiss();
  enter(base + '/second');
  await complete('Vela Second');
  await pause(220);
  await checked('extension-absent');
  await panel();
  click('extToggle:' + id);
  await idle('.extension-entry', 'enable');
  assert(enabled(), 'enabled again');
  await dismiss();
  enter(base + '/first');
  await complete('Vela First');
  await running();
  await panel();
  click('extRemove:' + id);
  click('extDelete:' + id);
  await idle('#ext-package', 'remove');
  assert(!$('.extension-entry'), 'removed');
  await dismiss();
  enter(base + '/second');
  await complete('Vela Second');
  await pause(220);
  await checked('extension-absent');
  send('disable, enable and removal verified');
}
