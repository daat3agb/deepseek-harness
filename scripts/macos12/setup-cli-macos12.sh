#!/usr/bin/env bash
# Prepare a local source checkout of DeepSeek Harness for macOS 12.7.6 (Intel x86_64) CLI / Web UI use.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "x86_64" ]]; then
  echo "Warning: This helper is intended for Intel macOS (x86_64). Continuing anyway..." >&2
fi

NODE_VER="$(node -p 'process.versions.node' 2>/dev/null || true)"
if [[ -z "$NODE_VER" ]]; then
  echo "Error: Node.js is not installed. Please install Node.js 22 LTS (e.g. v22.24.0 for macOS x64) from https://nodejs.org/dist/v22.24.0/" >&2
  exit 1
fi
NODE_MAJOR="${NODE_VER%%.*}"
if (( NODE_MAJOR < 22 )); then
  echo "Error: Node.js v$NODE_VER is too old. Please install Node.js 22 LTS (>= 22.22.0, e.g. v22.24.0)." >&2
  exit 1
fi

echo "==> Using Node.js v$NODE_VER"
if ! command -v pnpm >/dev/null 2>&1; then
  echo "==> Installing pnpm@11.28.5 via npm..."
  npm install -g pnpm@11.28.5
fi

echo "==> Installing workspace dependencies (skipping Electron download for CLI/Web mode)..."
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile

ADDON_REL="node_modules/node-addon-require-builtin-darwin-x64/prebuilt/darwin-x64-napi-v9.node"
if [[ -n "${DSH_MACOS12_REQUIRE_BUILTIN_PATH:-}" ]]; then
  echo "==> Installing prebuilt macOS 12 addon from $DSH_MACOS12_REQUIRE_BUILTIN_PATH..."
  find node_modules -path "*node-addon-require-builtin-darwin-x64/prebuilt/darwin-x64-napi-v9.node" -exec cp "$DSH_MACOS12_REQUIRE_BUILTIN_PATH" {} \;
elif command -v clang++ >/dev/null 2>&1; then
  echo "==> Rebuilding node-addon-require-builtin-darwin-x64 with -mmacosx-version-min=11.0..."
  TMP_ADDON="$(mktemp /tmp/darwin-x64-napi-v9.XXXXXX.node)"
  trap 'rm -f "$TMP_ADDON"' EXIT
  pnpm exec tsx scripts/macos12/rebuild-require-builtin.ts --out "$TMP_ADDON"
  find node_modules -path "*node-addon-require-builtin-darwin-x64/prebuilt/darwin-x64-napi-v9.node" -exec cp "$TMP_ADDON" {} \;
else
  echo "Warning: clang++ not found and DSH_MACOS12_REQUIRE_BUILTIN_PATH not set." >&2
  echo "Download darwin-x64-napi-v9.node from GitHub Actions artifacts and re-run with DSH_MACOS12_REQUIRE_BUILTIN_PATH=/path/to/darwin-x64-napi-v9.node" >&2
fi

if command -v vtool >/dev/null 2>&1; then
  while IFS= read -r SHERPA_NODE; do
    [[ -n "$SHERPA_NODE" ]] || continue
    echo "==> Updating sherpa-onnx.node Mach-O minos -> 12.0 ($SHERPA_NODE)..."
    vtool -set-build-version macos 12.0 15.0 -replace -output "${SHERPA_NODE}.macos12" "$SHERPA_NODE"
    mv "${SHERPA_NODE}.macos12" "$SHERPA_NODE"
    codesign --force --sign - "$SHERPA_NODE"
  done < <(find node_modules -path "*sherpa-onnx-darwin-x64/sherpa-onnx.node")
fi

echo "==> Building DeepSeek Harness (using low-memory tsrs compiler)..."
DSH_TYPESCRIPT_COMPILER=tsrs pnpm run build

echo ""
echo "Done! Start Web UI with:"
echo "  pnpm dsh web"
