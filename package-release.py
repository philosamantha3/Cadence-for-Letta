"""Package a signed build from build.sh. Only the manifest below may ship."""
from hashlib import sha256
from pathlib import Path
import json
import plistlib
import subprocess
import sys
import zipfile

root = Path(__file__).resolve().parent
app = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / "build/Cadence for Letta.app"
version = json.loads((root / "package.json").read_text())["version"]
base = app / "Contents"
meta = plistlib.loads((base / "Info.plist").read_bytes())
if (meta["CFBundleShortVersionString"] != version or app.name != "Cadence for Letta.app"
        or meta["CFBundleIdentifier"] != "com.github.philosamantha3.lettavoice"
        or meta["CFBundleDisplayName"] != "Cadence for Letta"
        or meta["CFBundleName"] != "Cadence for Letta"
        or meta["CFBundleExecutable"] != "Cadence"
        or meta["CFBundleIconFile"] != "Cadence.icns"):
    raise SystemExit("Build version or app name does not match.")
subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
resources = [
    "app/agents.mjs", "app/apple.mjs", "app/audio.mjs", "app/connection.mjs", "app/dependencies.mjs",
    "app/server.mjs", "app/tailnet.mjs", "app/duplex.py", "app/listen.py",
    "app/models.py", "app/recognize.py", "app/speak.py", "app/public/index.html",
    "app/public/mark.svg", "app/public/wordmark.svg", "app/public/orb.js", "app/public/style.css",
    "app/public/audio.js", "app/public/mic.js", "app/public/ui.js",
    "install-runtime.sh", "package.json", "package-lock.json", "requirements.lock",
]
expected = {
    "Info.plist", "MacOS/Cadence", "MacOS/VoiceRenderer",
    "Resources/Cadence.icns", "_CodeSignature/CodeResources",
    *("Resources/" + name for name in resources),
}
actual = set()
for path in app.rglob("*"):
    if path.is_symlink():
        raise SystemExit(f"Unexpected symlink in app: {path.name}")
    if path.is_file():
        actual.add(str(path.relative_to(base)))
if expected != actual:
    raise SystemExit(f"Unexpected package contents: {sorted(expected ^ actual)}")
for name in resources:
    if (base / "Resources" / name).read_bytes() != (root / name).read_bytes():
        raise SystemExit(f"Stale app resource: {name}")

out = root / "downloads"
out.mkdir(exist_ok=True)
archive = out / f"Cadence-for-Letta-{version}-macOS-arm64.zip"
with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED) as bundle:
    for path in [root / "Start Here.txt", *(base / name for name in sorted(expected))]:
        rel = path.relative_to(app.parent) if app in path.parents else Path(path.name)
        item = zipfile.ZipInfo(f"Cadence for Letta {version}/{rel}")
        item.create_system = 3
        item.external_attr = (0o100755 if path.stat().st_mode & 0o111 else 0o100644) << 16
        bundle.writestr(item, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
digest = sha256(archive.read_bytes()).hexdigest()
(out / (archive.name + ".sha256")).write_text(f"{digest}  {archive.name}\n")
print(archive.name, digest)
