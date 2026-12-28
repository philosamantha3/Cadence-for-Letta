#!/bin/bash
# Used by first launch and by local builds. Run as the logged-in user.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
if [[ "$(uname -m)" != arm64 || "$(sw_vers -productVersion | cut -d. -f1)" -lt 15 ]]; then
  echo "Cadence for Letta needs an Apple silicon Mac with macOS 15 or later." >&2
  exit 1
fi
export PATH="/opt/homebrew/opt/node@22/bin:/opt/homebrew/opt/python@3.11/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PYTHONNOUSERSITE=1
unset NODE_OPTIONS NODE_PATH PYTHONPATH PYTHONHOME VIRTUAL_ENV
DIR="$HOME/Library/Application Support/Cadence for Letta/Community"
LEGACY="$HOME/Library/Application Support/Letta Voice/Community"
if [[ ! -e "$DIR" && -d "$LEGACY" ]]; then DIR="$LEGACY"; fi
mkdir -p "$DIR"
check_node() {
  command -v npm >/dev/null && node -e 'const [major,minor] = process.versions.node.split(".").map(Number); process.exit(major>22 || (major===22 && minor>=19) ? 0:1)' 2>/dev/null
}
missing=()
if ! check_node; then missing+=(node@22); fi
if ! command -v python3.11 >/dev/null; then missing+=(python@3.11); fi
if (( ${#missing[@]} )); then
  if [[ ! -x /opt/homebrew/bin/brew ]]; then
    echo "Install Homebrew from https://brew.sh and reopen Cadence for Letta. Missing ${missing[*]}." >&2
    exit 2
  fi
  echo "STEP Installing ${missing[*]} with Homebrew"
  /opt/homebrew/bin/brew install "${missing[@]}"
  hash -r
fi
check_node || { echo "Please install Node.js 22.19 or newer." >&2; exit 1; }
command -v python3.11 >/dev/null || { echo "Please install Python 3.11." >&2; exit 1; }
echo "STEP Installing the Letta SDK"
cp package.json package-lock.json "$DIR/"
npm ci --prefix "$DIR" --no-audit --no-fund --legacy-peer-deps --ignore-scripts
node --input-type=module -e "await import('./app/dependencies.mjs')"
echo "STEP Preparing the speech engine"
if [[ ! -x "$DIR/runtime/bin/python" ]]; then python3.11 -m venv "$DIR/runtime"; fi
PY="$DIR/runtime/bin/python"
"$PY" -m pip --disable-pip-version-check install --only-binary=:all: -r requirements.lock
"$PY" -m pip --disable-pip-version-check check
export HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_IMPLICIT_TOKEN=1
unset HF_HOME HUGGINGFACE_HUB_CACHE HF_HUB_CACHE XDG_CACHE_HOME
"$PY" -B -u app/models.py
echo "STEP Checking the installation"
"$PY" -B -c "import mlx.core, mlx_audio, webrtcvad, faster_whisper, numpy, scipy, onnxruntime"
node -p "require('./package.json').version" > "$DIR/runtime-version.tmp"
mv "$DIR/runtime-version.tmp" "$DIR/runtime-version"
echo "STEP Ready"
