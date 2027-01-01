import fs from 'node:fs';
import path from 'node:path';

// Fixed build inputs for the desktop protocol and Android's private WebView.
export const themes = ['north', 'dawn', 'orbit'];
export const families = ['inter', 'manrope', 'onest'];
export const subsets = ['latin', 'cyrillic'];

export const themeFiles = new Map();
for (const theme of themes) {
  for (const suffix of ['', '-thumb']) {
    const name = theme + suffix + '.webp';
    themeFiles.set(name, 'assets/' + name);
  }
}
for (const family of families) {
  for (const subset of subsets) {
    const name = family + '-' + subset;
    themeFiles.set(
      name + '.woff2',
      'node_modules/@fontsource-variable/' + family + '/files/' + name + '-wght-normal.woff2'
    );
  }
}

export function installThemeFiles(root) {
  const dir = path.join(root, 'theme');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, source] of themeFiles) {
    const file = path.join(dir, name);
    const bytes = fs.readFileSync(source);
    if (!fs.existsSync(file) || !bytes.equals(fs.readFileSync(file))) fs.writeFileSync(file, bytes);
  }
}
