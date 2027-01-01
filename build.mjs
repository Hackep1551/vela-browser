import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { build } from 'esbuild';
import { families, installThemeFiles, subsets, themeFiles, themes } from './scripts/ui-assets.mjs';
import * as Lucide from 'lucide';
import * as brands from 'simple-icons';
import { fileURLToPath } from 'node:url';
process.chdir(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => fs.readFileSync(p, 'utf8');
const symbols = {};
const icons = [
  'Columns2',
  'ArrowLeftRight',
  'Maximize2',
  'Combine',
  'Laptop',
  'Smartphone',
  'QrCode',
  'RefreshCw',
  'Languages',
  'BookOpen',
  'Zap',
  'Pause',
  'Play',
  'Focus',
  'Volume2',
  'MonitorSmartphone',
  'BellOff',
  'CircleHelp',
  'ListFilter',
  'CheckCheck',
  'Link2',
  'Ellipsis',
  'Timer',
  'MousePointerClick',
  'BadgeCheck',
  'Archive',
  'Cloud',
  'CloudOff',
  'Unlink',
  'Gauge',
  'MemoryStick',
  'ShieldOff',
  'Clock4',
  'Battery',
  'RectangleHorizontal',
  'ScreenShare',
  'Puzzle',
  'Copy',
  'FileArchive',
  'ShieldCheck',
  'BookOpenText',
  'Pin',
  'PinOff',
  'Aperture',
  'ArrowDown',
  'ArrowDownToLine',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowUpRight',
  'AudioLines',
  'Bookmark',
  'BriefcaseBusiness',
  'Check',
  'ChevronDown',
  'ChevronLeft',
  'ChevronRight',
  'CircleCheck',
  'CircleMinus',
  'CircleX',
  'Clock3',
  'CodeXml',
  'CreditCard',
  'Database',
  'EllipsisVertical',
  'ExternalLink',
  'Eye',
  'EyeOff',
  'Feather',
  'FileText',
  'Folder',
  'FolderOpen',
  'FolderPlus',
  'GalleryHorizontalEnd',
  'GalleryVerticalEnd',
  'Globe',
  'History',
  'House',
  'Info',
  'KeyRound',
  'Layers',
  'LayoutGrid',
  'LockKeyhole',
  'Minus',
  'Moon',
  'Mountain',
  'MousePointer2',
  'Orbit',
  'Palette',
  'PanelLeft',
  'PanelLeftClose',
  'PanelLeftOpen',
  'PanelRightClose',
  'PanelTop',
  'Paperclip',
  'Pencil',
  'Plus',
  'RotateCw',
  'Search',
  'Settings',
  'Settings2',
  'Shield',
  'SlidersHorizontal',
  'Sparkles',
  'Square',
  'SquarePen',
  'Star',
  'StarOff',
  'Sun',
  'Trash2',
  'TriangleAlert',
  'Undo2',
  'Upload',
  'UserRound',
  'WifiOff',
  'X',
];
for (const name of icons) {
  if (!Lucide[name]) throw new Error('Unknown icon ' + name);
  symbols[name] = Lucide[name]
    .map(
      ([t, a]) =>
        '<' +
        t +
        ' ' +
        Object.entries(a)
          .map(([k, v]) => k + '="' + v + '"')
          .join(' ') +
        '/>'
    )
    .join('');
}
const logos = {};
for (const key of 'Github Figma Youtube Rust Spotify Telegram Notion Discord Gmail Duckduckgo Google Googledrive Dribbble Unsplash Linear Vercel Mdnwebdocs Reddit Pinterest Behance Twitch Wikipedia Dropbox'.split(
  ' '
)) {
  const b = brands['si' + key];
  if (b) logos[key.toLowerCase()] = [b.path, '#' + b.hex];
}
installThemeFiles('browser/ui');
let credits = '';
for (const font of families) {
  const folder = 'node_modules/@fontsource-variable/' + font + '/';
  credits += font + '\n' + read(folder + 'LICENSE') + '\n';
}
credits +=
  read('node_modules/lucide/LICENSE') +
  '\nSimple Icons\n' +
  read('node_modules/simple-icons/LICENSE.md') +
  '\n' +
  read('node_modules/simple-icons/DISCLAIMER.md');
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/Third-party.txt', credits);
const nativeScript = (
  await build({
    entryPoints: ['src/main.js'],
    bundle: true,
    write: false,
    format: 'iife',
    loader: { '.css': 'text' },
    target: ['es2020'],
    charset: 'utf8',
    minify: true,
  })
).outputFiles[0].text;
const template = read('src/window.html')
  .replace(
    '/*THEME*/',
    () =>
      read('src/style.css') +
      '\n' +
      read('browser/ui/browser.css') +
      '\n' +
      read('browser/ui/assistant.css') +
      '\n' +
      read('browser/ui/extensions.css') +
      '\n' +
      read('browser/ui/wallet.css') +
      '\n' +
      read('browser/ui/android.css') +
      '\n' +
      read('browser/ui/navigation.css') +
      '\n' +
      read('browser/ui/settings.css') +
      '\n' +
      read('browser/ui/panes.css')
  )
  .replace('/*BUNDLE*/', () => nativeScript.replace(/<\/script/gi, '<\\/script'))
  .replace('/*CREDITS*/', () => credits.replaceAll('--', '—'));

// In WebView2 a self-contained document uses less private memory across long
// sessions. WebKit and Android load only the selected wallpaper and font.
function writeWindow(filename, embedded) {
  function resource(name) {
    const source = themeFiles.get(name);
    if (!source) throw Error('Unregistered theme file ' + name);
    if (!embedded) return 'theme/' + name;
    const mime = name.endsWith('.webp') ? 'image/webp' : 'font/woff2';
    return 'data:' + mime + ';base64,' + fs.readFileSync(source).toString('base64');
  }
  const assets = {},
    thumbs = {};
  for (const t of themes) {
    assets[t] = resource(t + '.webp');
    thumbs[t] = resource(t + '-thumb.webp');
  }
  let fonts = '';
  for (const font of families) {
    for (const part of subsets) {
      const url = resource(font + '-' + part + '.woff2');
      fonts +=
        '@font-face{font-family:' +
        font +
        ';font-weight:100 900;font-style:normal;font-display:swap;src:url(' +
        url +
        ') format("woff2");' +
        (part === 'cyrillic' ? 'unicode-range:U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;' : '') +
        '}\n';
    }
  }
  const policy = embedded ? 'img-src data:; font-src data:' : "img-src 'self' data:; font-src 'self'";
  const html = template
    .replace('/*MEDIA_POLICY*/', policy)
    .replace('/*FONTS*/', () => fonts)
    .replace('/*DATA*/', () => 'const LIB=' + JSON.stringify({ symbols, logos, assets, thumbs }) + ';');
  // Only the bundled interface script may run in the privileged document.
  const program = html.match(/<script>([\s\S]+?)<\/script>/)[1].replace(/\r\n?/g, '\n');
  const hash = createHash('sha256').update(program, 'utf8').digest('base64');
  fs.writeFileSync(
    'browser/ui/' + filename,
    html.replace("script-src 'unsafe-inline'", "script-src 'sha256-" + hash + "'")
  );
  console.log('Browser UI · ' + filename + ' · ' + Math.round(Buffer.byteLength(html) / 1024) + ' KiB');
}

writeWindow('vela.html', false);
writeWindow('vela-windows.html', true);
