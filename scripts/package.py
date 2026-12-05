"""Build one panel ZIP from its folder, with the checks CodeNomad applies on install.

Usage: python scripts/package.py <folder> <destination>
"""
import hashlib
import json
import pathlib
import re
import sys
import zipfile

LIMIT = 2 * 1024 * 1024
MODULE = re.compile(r"^[a-z][a-z0-9_-]{0,39}\.(?:js|ts|jsx|tsx|json)$")
OPENCODE = re.compile(r"^opencode/(?:agents/[a-z][a-z0-9-]{0,39}\.md|skills/[a-z][a-z0-9-]{0,63}/SKILL\.md"
                      r"|[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(?:md|txt))$")
ENTRIES = {"init.js", "init.ts", "init.jsx", "init.tsx"}

source = pathlib.Path(sys.argv[1])
destination = pathlib.Path(sys.argv[2])
manifest_text = (source / "manifest.json").read_text(encoding="utf-8")
manifest = json.loads(manifest_text)
permissions = manifest.get("permissions", [])
if len(manifest_text.encode("utf-8")) > 4096 or manifest.get("apiVersion") != 1:
    raise SystemExit("manifest.json: apiVersion 1 and at most 4 KiB")
if "session.context" not in permissions:
    raise SystemExit("manifest.json: permissions must include session.context")
# preview.json stands in for the application in the author's preview and is never shipped.
modules = sorted(p.name for p in source.iterdir() if p.is_file() and MODULE.match(p.name)
                 and p.name not in ("manifest.json", "preview.json"))
opencode = sorted(p.relative_to(source).as_posix() for p in (source / "opencode").rglob("*") if p.is_file()) \
    if (source / "opencode").is_dir() else []
if any(not OPENCODE.match(name) for name in opencode):
    raise SystemExit("opencode/: only agents/<id>.md, skills/<id>/SKILL.md and notices")
agents = "opencode.agents" in permissions
if agents != any(name.startswith(("opencode/agents/", "opencode/skills/")) for name in opencode) \
        or opencode and not agents:
    raise SystemExit("opencode.agents comes with at least one agent or skill under opencode/, and only then")
if len(ENTRIES.intersection(modules)) != 1 or len(modules) + len(opencode) > 16:
    raise SystemExit("one init module and at most 16 files besides the manifest")

name = f"{manifest['id']}-{manifest['version']}.zip"
destination.mkdir(parents=True, exist_ok=True)
target = destination / name
total = 0
with zipfile.ZipFile(target, "w") as archive:
    for filename in ["manifest.json", *modules, *opencode]:
        contents = (source / filename).read_text(encoding="utf-8").encode("utf-8")
        total += len(contents)
        info = zipfile.ZipInfo(filename, date_time=(1980, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        archive.writestr(info, contents)
if total > LIMIT or target.stat().st_size > LIMIT:
    raise SystemExit("package exceeds 2 MiB")
print(f"{hashlib.sha256(target.read_bytes()).hexdigest()}  {target}")
