#!/usr/bin/env bash
# Installs a private SearXNG instance into ./searxng for the app's web_search tool.
# Re-run any time to update it. The qt-chat server (npm start or npm run dev) starts it automatically.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="$PWD/searxng"
PY="$DIR/.venv/bin/python"

command -v uv >/dev/null || { echo "uv is not installed. See https://docs.astral.sh/uv/getting-started/installation/" >&2; exit 1; }
mkdir -p "$DIR"

if [ -d "$DIR/src/.git" ]; then
  echo "→ Updating SearXNG source"
  git -C "$DIR/src" pull --ff-only --quiet
else
  echo "→ Downloading SearXNG source"
  git clone --depth 1 --quiet https://github.com/searxng/searxng.git "$DIR/src"
fi

echo "→ Creating Python 3.12 environment"
uv venv --quiet --allow-existing --python 3.12 "$DIR/.venv"

echo "→ Installing SearXNG"
uv pip install --quiet --python "$PY" -U pip setuptools wheel pyyaml msgspec typing_extensions
uv pip install --quiet --python "$PY" -r "$DIR/src/requirements.txt"
uv pip install --quiet --python "$PY" --no-build-isolation -e "$DIR/src"

if [ ! -f "$DIR/settings.yml" ]; then
  echo "→ Writing searxng/settings.yml"
  cat > "$DIR/settings.yml" <<YML
# Private SearXNG for qt-chat. Only reachable from this computer (127.0.0.1).
use_default_settings: true
general:
  instance_name: "qt-chat search"
server:
  bind_address: "127.0.0.1"
  port: 8888
  secret_key: "$(openssl rand -hex 32)"
  limiter: false        # rate limiter is for public instances; this one is private
  image_proxy: false
search:
  safe_search: 0
  formats: [html, json] # the app uses the JSON API
YML
fi

echo "✓ SearXNG installed. Restart qt-chat and turn on Search in the composer."
