"""Create the unsigned, deterministic release manifest for Vela."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import re

ASSETS = ("Vela-android.apk", "Vela-linux-x86_64.tar.gz", "Vela-windows-x64.exe")


def manifest(folder: Path, tag: str) -> bytes:
    if not re.fullmatch(r"v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", tag):
        raise ValueError("Expected a stable tag, e.g. v1.2.3")
    files = {}
    for name in ASSETS:
        body = (folder / name).read_bytes()
        if not 0 < len(body) <= 96 * 1024 * 1024:
            raise ValueError(f"Unsupported size for {name}")
        files[name] = {"size": len(body), "sha256": sha256(body).hexdigest()}
    data = {"schema": 1, "app": "app.vela.browser", "tag": tag, "files": files}
    return (json.dumps(data, indent=2, sort_keys=True) + "\n").encode("ascii")


if __name__ == "__main__":
    args = ArgumentParser(description=__doc__)
    args.add_argument("folder", type=Path)
    args.add_argument("tag")
    options = args.parse_args()
    (options.folder / "vela-update.json").write_bytes(manifest(options.folder, options.tag))
