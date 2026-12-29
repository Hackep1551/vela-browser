"""Collect notices for desktop or Android release dependencies (Python 3.11+)."""
from collections import defaultdict
from pathlib import Path
import os
import re
import subprocess
import tomllib
import sys

root=Path(__file__).resolve().parent.parent
os.chdir(root)
android = len(sys.argv) == 3 and sys.argv[1] == '--android'
if len(sys.argv) != 1 and not android:
    raise SystemExit('Usage: notices.py [--android OUTPUT]')
manifest = 'android/rust/Cargo.toml' if android else 'browser/Cargo.toml'
targets = (['aarch64-linux-android','armv7-linux-androideabi','x86_64-linux-android','i686-linux-android']
           if android else ['x86_64-pc-windows-msvc','x86_64-unknown-linux-gnu','aarch64-apple-darwin','x86_64-apple-darwin'])
tree=set()
for target in targets:
    cmd=['cargo','tree','--locked','--manifest-path',manifest,
         '--target',target,'--prefix','none','--format','{p}','--edges','normal,build']
    listing=subprocess.run(cmd,capture_output=True,text=True,encoding='utf-8',check=True).stdout
    for line in listing.splitlines():
        parsed=re.match(r'^(\S+) v([^ ]+)',line)
        if parsed and parsed[1] not in ('vela','vela-android'):
            tree.add((parsed[1],parsed[2]))
source=Path(os.environ.get('CARGO_HOME',Path.home()/'.cargo'))/'registry'/'src'
rows=[]
texts=defaultdict(list)
for name,version in sorted(tree):
    crate=next(source.glob(f'*/{name}-{version}'))
    info=tomllib.loads((crate/'Cargo.toml').read_text('utf-8'))['package']
    assert info['name']==name and info['version']==version
    label=f'{name} {version}'
    rows.append(f"{label} | {info.get('license','See source')} | https://crates.io/crates/{name}/{version}")
    for f in sorted(crate.iterdir()):
        if f.is_file() and f.name.lower().startswith(('license','licence','notice','copyright','copying','unlicense','authors')) and f.suffix!='.spdx':
            data=f.read_text('utf-8',errors='replace').strip()
            if data:texts[data].append(f'{label} ({f.name})')
out=['Vela Browser | Rust '+('Android' if android else 'desktop')+' dependencies',*rows,'']
for license_text,dependencies in texts.items():
    out.extend(['-'*74,*dependencies,'',license_text,''])
dist = Path('dist')
dist.mkdir(exist_ok=True)
ui = '' if android else (dist/'Third-party.txt').read_text('utf-8')
output = Path(sys.argv[2]) if android else dist/'THIRD-PARTY-NOTICES.txt'
output.parent.mkdir(parents=True,exist_ok=True)
output.write_text('\n'.join(out) + '\n' + ui, encoding='utf-8')
print('Dependency manifests:',len(rows),'unique notice texts:',len(texts))
