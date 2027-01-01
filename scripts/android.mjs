// Called by Gradle before the Android resources are merged.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { installThemeFiles } from './ui-assets.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const out = path.join(root, 'android/build/generated/vela');
const ndk = process.env.VELA_NDK || process.env.ANDROID_NDK_HOME;
const targetDir = process.env.CARGO_TARGET_DIR || path.join(root, 'android/rust/target');
if (!ndk) throw new Error('Set ANDROID_NDK_HOME or use the Android Gradle task.');
const host = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const windows = process.platform === 'win32';
const bin = path.join(ndk, 'toolchains/llvm/prebuilt', host + '-x86_64', 'bin');
const tool = (name) => path.join(bin, name + (windows ? '.exe' : ''));
const abis = {
  'arm64-v8a': ['aarch64-linux-android', 'aarch64-linux-android'],
  'armeabi-v7a': ['armv7-linux-androideabi', 'armv7a-linux-androideabi'],
  x86_64: ['x86_64-linux-android', 'x86_64-linux-android'],
  x86: ['i686-linux-android', 'i686-linux-android'],
};
const run = (cmd, args, env = process.env) => {
  const result = spawnSync(cmd, args, { env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
};
run(process.execPath, ['build.mjs']);
installThemeFiles(path.join(out, 'assets'));
fs.copyFileSync('browser/ui/vela.html', path.join(out, 'assets/vela.html'));
fs.copyFileSync('dist/Third-party.txt', path.join(out, 'assets/Third-party.txt'));
const requested = process.env.VELA_ABIS?.split(',') || Object.keys(abis);
if (requested.some((x) => !Object.hasOwn(abis, x))) throw new Error('Unsupported Android ABI');
for (const [abi, [target, arch]] of Object.entries(abis)) {
  const to = path.join(out, 'lib', abi);
  const file = path.join(to, 'libvela.so');
  if (!requested.includes(abi)) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    continue;
  }
  const name = target.replaceAll('-', '_'),
    key = 'CARGO_TARGET_' + name.toUpperCase();
  const env = {
    ...process.env,
    CARGO_TARGET_DIR: targetDir,
    [key + '_LINKER']: tool('clang'),
    [key + '_RUSTFLAGS']: [
      '-C',
      'link-arg=--target=' + arch + '28',
      '-C',
      'link-arg=-Wl,-z,max-page-size=16384',
      '--remap-path-prefix=' + root.slice(0, -1) + '=app',
      '--remap-path-prefix=' + (process.env.USERPROFILE || process.env.HOME || root) + '=home',
    ].join(' '),
    ['CC_' + name]: tool('clang'),
    ['CFLAGS_' + name]: '--target=' + arch + '28 -fPIC',
    ['AR_' + name]: tool('llvm-ar'),
    ['RANLIB_' + name]: tool('llvm-ranlib'),
  };
  run(
    'cargo',
    [
      'build',
      '--manifest-path',
      'android/rust/Cargo.toml',
      '--release',
      '--locked',
      '--target',
      target,
      '-j',
      '6',
    ],
    env
  );
  fs.mkdirSync(to, { recursive: true });
  fs.copyFileSync(path.join(targetDir, target, 'release/libvela.so'), file);
}
