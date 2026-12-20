#!/bin/sh
set -eu

# Ensure agentapi is resolvable even outside a sidecar environment.
if [ -d "${HOME}/.gemini/antigravity/bin" ]; then
  case ":${PATH:-}:" in
    *":${HOME}/.gemini/antigravity/bin:"*) ;;
    *) PATH="${HOME}/.gemini/antigravity/bin:${PATH:-/usr/bin:/bin}" ;;
  esac
  export PATH
fi

NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
elif [ -x "${HOME}/.local/node/bin/node" ]; then
  NODE_BIN="${HOME}/.local/node/bin/node"
elif [ -x "/opt/homebrew/bin/node" ]; then
  NODE_BIN="/opt/homebrew/bin/node"
elif [ -x "/usr/local/bin/node" ]; then
  NODE_BIN="/usr/local/bin/node"
fi

if [ -z "${NODE_BIN}" ]; then
  echo "antigravity-im-bridge: unable to locate node binary" >&2
  exit 127
fi

exec "${NODE_BIN}" "$@"
