"""Collect notices for the resolved desktop dependency trees (Python 3.11+)."""
from collections import defaultdict
from pathlib import Path
import os
import re
import subprocess
import tomllib

root=Path(__file__).resolve().parent.parent
os.chdir(root)
tree=set()
for target in ['x86_64-pc-windows-msvc','x86_64-unknown-linux-gnu','aarch64-apple-darwin','x86_64-apple-darwin']:
    cmd=['cargo','tree','--locked','--manifest-path','browser/Cargo.toml',
         '--target',target,'--prefix','none','--format','{p}','--edges','normal,build']
    listing=subprocess.run(cmd,capture_output=True,text=True,encoding='utf-8',check=True).stdout
    for line in listing.splitlines():
        parsed=re.match(r'^(\S+) v([^ ]+)',line)
        if parsed and parsed[1]!='vela':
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
out=['Vela Browser | Rust desktop dependencies',*rows,'']
for license_text,dependencies in texts.items():
    out.extend(['-'*74,*dependencies,'',license_text,''])
dist = Path('dist')
dist.mkdir(exist_ok=True)
ui = (dist/'Third-party.txt').read_text('utf-8')
(dist/'THIRD-PARTY-NOTICES.txt').write_text('\n'.join(out) + '\n' + ui, encoding='utf-8')
print('Dependency manifests:',len(rows),'unique notice texts:',len(texts))
