#!/bin/sh
set -eu

# Ensure agentapi, node, and codex are resolvable under sidecar, launchd, and systemd.
for dir in \
  "${HOME}/.gemini/antigravity/bin" \
  "${HOME}/.local/bin" \
  "${HOME}/.npm-global/bin" \
  "${HOME}/.local/node/bin" \
  "/opt/homebrew/bin" \
  "/usr/local/bin"
do
  if [ -d "${dir}" ]; then
    case ":${PATH:-}:" in
      *":${dir}:"*) ;;
      *) PATH="${dir}:${PATH:-/usr/bin:/bin}" ;;
    esac
  fi
done
export PATH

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
