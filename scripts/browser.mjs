import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const isWindows = process.platform === 'win32',
  isMac = process.platform === 'darwin';
const args = new Set(process.argv.slice(2));
const env = { ...process.env };
if (isWindows && !env.RUSTUP_HOME && !env.CARGO_HOME && fs.existsSync('.work/cargo/bin/cargo.exe')) {
  env.CARGO_HOME = path.join(root, '.work', 'cargo');
  env.RUSTUP_HOME = path.join(root, '.work', 'rustup');
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') || 'PATH';
  env[pathKey] = path.join(env.CARGO_HOME, 'bin') + path.delimiter + env[pathKey];
  env.CARGO_TARGET_DIR ||= path.join(root, '.work', 'target');
}
env.CARGO_TARGET_DIR = path.resolve(env.CARGO_TARGET_DIR || 'browser/target');

function run(bin, argv, check = false) {
  const p = spawnSync(bin, argv, { env, stdio: 'inherit', windowsHide: true });
  if (p.error) throw p.error;
  if (check) {
    const log = path.join(os.tmpdir(), 'Vela-Check-' + p.pid + '.txt');
    if (fs.existsSync(log)) process.stdout.write(fs.readFileSync(log, 'utf8'));
  }
  if (p.status !== 0) throw Error(path.basename(bin) + ' завершился с кодом ' + (p.status ?? p.signal));
}

run(process.execPath, ['build.mjs']);
const cargoArgs = ['--manifest-path', 'browser/Cargo.toml', '--release', '--locked'];
if (args.has('--offline')) cargoArgs.push('--offline');
if (args.has('--check')) run('cargo', ['test', ...cargoArgs]);
run('cargo', ['build', ...cargoArgs]);
const exe = path.join(env.CARGO_TARGET_DIR, 'release', isWindows ? 'vela.exe' : 'vela');
if (args.has('--check')) run(exe, ['--check'], true);
if (args.has('--check') || args.has('--extensions')) run(exe, ['--check-extensions'], true);
if (args.has('--online')) run(exe, ['--check-online'], true);
if (args.has('--proxy') || (args.has('--check') && !isMac)) run(exe, ['--check-proxy'], true);
if (args.has('--tor')) run(exe, ['--check-tor'], true);
if (args.has('--search')) run(exe, ['--check-search'], true);

const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const windowsName = args.has('--versioned') ? `Vela-${version}.exe` : 'Vela.exe';
const target = isMac ? 'Vela.app/Contents/MacOS/Vela' : isWindows ? windowsName : 'vela';
if (isMac) {
  fs.mkdirSync('Vela.app/Contents/MacOS', { recursive: true });
  fs.mkdirSync('Vela.app/Contents/Resources', { recursive: true });
  fs.copyFileSync('browser/macos/Info.plist', 'Vela.app/Contents/Info.plist');
}
fs.copyFileSync(exe, target);
if (!isWindows) fs.chmodSync(target, 0o755);
if (isMac) run('codesign', ['--force', '--sign', '-', 'Vela.app']);
console.log('Готово — ' + path.resolve(isMac ? 'Vela.app' : target));
