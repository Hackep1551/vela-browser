import { test } from 'node:test';
import { build } from 'esbuild';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
const bundle = await build({
  stdin: {
    contents: `export * from './src/assistant-tools.js';export {formatReply} from './src/assistant-render.js';export {parseEntry,onionAddress} from './src/model.js';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'cjs',
});
const module = { exports: {} };
runInNewContext(bundle.outputFiles[0].text, {
  module,
  URL,
  TextEncoder,
  LIB: { logos: { notion: [''], spotify: [''] }, symbols: { ArrowUpRight: '<path/>' } },
  document: { body: { dataset: { theme: 'north', entry: 'main' } } },
  navigator: { platform: 'Win32' },
  location: { hash: '' },
  localStorage: { getItem: () => null, setItem: () => {} },
});
const {
  engines,
  searchUrl,
  externalLink,
  formatReply,
  validTool,
  conversation,
  pageExcerpt,
  resultPair,
  parseEntry,
  onionAddress,
} = module.exports;
test('six real search engines encode the submitted query exactly once', () => {
  const term = 'Vela & Rust + браузер';
  const results = Object.keys(engines).map((key) => new URL(searchUrl(key, term)));
  assert.equal(new Set(results.map((r) => r.hostname)).size, 6);
  for (const url of results) {
    assert.equal(url.protocol, 'https:');
    assert.equal([...url.searchParams.values()][0], term);
  }
  assert.equal(searchUrl('constructor', term), null);
  assert.equal(searchUrl('brave', ''), null);
});
test('onion hosts do not fall through to external search', () => {
  for (const s of [
    'example.onion',
    'Example.OnIoN.:443',
    'http://test.onion/a?q=1',
    'домен。onion',
    'find x.onion page',
    '//sample.onion',
  ]) {
    assert.equal(onionAddress(s), true, s);
    assert.equal(parseEntry(s), null, s);
    assert.equal(searchUrl('yandex', s), null);
  }
  assert.ok(parseEntry('onion rings'));
  assert.equal(onionAddress('https://example.org/onion'), false);
});
test('restrict model links and reject ambiguous or unknown tool arguments', () => {
  for (const s of [
    'https://localhost/',
    'https://192.168.1.2',
    'https://0x7f000001/',
    'https://[::1]',
    'http://example.com',
    'file:///x',
    'javascript:void(0)',
    'https://a@host.example/',
    'https://a.local/',
    'https://foo.onion/',
    'https://download.example/file.cmd',
    'https://host.test:8800',
    'https://example.org/path\u202e',
    'https://vela.browser/',
    'https://www.example.org/logout',
  ]) {
    assert.equal(externalLink(s), null, s);
  }
  assert.equal(externalLink('https://example.org'), 'https://example.org/');
  assert.ok(validTool({ id: 'a', name: 'click', args: { target: 9 } }));
  for (const [name, args] of [
    ['click', { target: 0 }],
    ['click', { target: 65 }],
    ['click', { target: '2' }],
    ['click', { target: 1, code: 'x' }],
    ['read_page', { all: true }],
    ['search_web', { engine: 'unknown', query: 'a' }],
    ['upload', {}],
    ['scroll', { direction: 'left' }],
  ]) {
    assert.equal(validTool({ id: 'test', name, args }), false, name);
  }
});
test('the preview contains text, origin and choices, never hidden click addresses', () => {
  const excerpt = pageExcerpt({
    origin: 'https://example.org',
    at: 'https://example.org/private',
    text: 'test',
    choices: [
      {
        target: 1,
        kind: 'link',
        label: 'News',
        href: 'https://example.org/news?ref=a',
        origin: 'https://example.org',
      },
    ],
  });
  assert.ok(excerpt.includes('News'));
  assert.ok(excerpt.includes('test'));
  assert.ok(!/private|ref=/.test(excerpt));
});
test('rendered messages escape HTML and never load embedded media', () => {
  const text = formatReply(
    '<script>bad</script> **OK** [no](javascript:foo) [foo](https://example.org/aaa) <img src=a>'
  );
  assert.ok(!/<script>|<img |href=|src="a"/.test(text));
  assert.ok(text.includes('<strong>OK</strong>'));
  assert.ok(text.includes('foo · example.org'));
});
test('truncate history by complete turns, never orphan a tool result', () => {
  const lines = [];
  for (let i = 0; i < 40; i++) {
    lines.push(
      { role: 'user', content: 'Question ' + i },
      ...resultPair({ id: 'c' + i, name: 'read_page', args: {} }, '', 'data'),
      { role: 'assistant', content: 'Answer ' + i }
    );
  }
  const context = conversation(lines, true);
  assert.ok(context.length <= 56);
  assert.equal(context[0].role, 'user');
  assert.equal(context.at(-1).content, 'Answer 39');
  for (const [i, m] of context.entries())
    if (m.role === 'tool') assert.equal(m.tool_call_id, context[i - 1].tool_calls[0].id);
  assert.ok(!conversation(lines, false).some((m) => m.role === 'tool' || m.tool_calls));
});
