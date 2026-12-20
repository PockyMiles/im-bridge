---
name: im-bridge
description: Set up, authenticate, check status, configure Codex CLI or OpenAI / compatible API backends, manage standalone daemons, manage allowlists, and send test messages for WeChat Bridge (WeChat iLink Bot QR login).
---

# WeChat Bridge Setup & Operations Runbook

Use this skill when the user wants to connect **WeChat** (via Tencent's official iLink Bot QR protocol) to **Antigravity**, local **Codex CLI**, or an **OpenAI / OpenAI-compatible API** backend, inspect status, manage allowlists, or troubleshoot message delivery.

Resolve the CLI launcher portably across Antigravity, Codex, and standalone clones:

```bash
IM_BRIDGE_ROOT="${IM_BRIDGE_HOME:-}"
if [ -z "$IM_BRIDGE_ROOT" ]; then
  if [ -f "./src/cli/index.mjs" ]; then
    IM_BRIDGE_ROOT="$(pwd)"
  elif [ -d "$HOME/.codex/skills/im-bridge" ] && [ -f "$HOME/.codex/skills/im-bridge/../../src/cli/index.mjs" ]; then
    IM_BRIDGE_ROOT="$(cd "$HOME/.codex/skills/im-bridge/../.." && pwd)"
  elif [ -d "$HOME/.gemini/config/plugins/im-bridge" ]; then
    IM_BRIDGE_ROOT="$HOME/.gemini/config/plugins/im-bridge"
  fi
fi
CLI="$IM_BRIDGE_ROOT/bin/run-node.sh $IM_BRIDGE_ROOT/src/cli/index.mjs"
```

*(If `im-bridge` is globally linked via npm, you can also run `im-bridge <command>` directly.)*

## 1. Check Current Status

```bash
$CLI status
```

Inspect:
- `config.defaultBackend`: `antigravity`, `codex`, or `openai`
- `config.backends.codex`: `resolvedBin`, `available`, `workspace`, `model`, `sandbox`, `fullAuto`
- `config.backends.openai`: `baseUrl`, `model`, `apiMode`, `webSearch`, `hasApiKey`
- `config.channels.wechat`: `enabled`, `hasBotToken`, `allowlist`
- `wechat.auth_status`: `unconfigured`, `ok`, or `expired`
- `sessions`: mapped Antigravity conversations, `codexThreadId`, `openaiHistoryTurns`, and `wechatWindowActive` (24h window status)

## 2. WeChat Login (Official iLink QR Code)

1. Run the QR login command:
   ```bash
   $CLI login-wechat
   ```
2. Show the user the generated QR code image at `~/.gemini/antigravity/im-bridge/wechat-qr.png` (and/or the terminal QR output) and ask them to scan it with WeChat and confirm on their phone.
3. Once confirmed, `login-wechat` automatically:
   - Saves credentials (`botToken`, `botId`, `ownerUserId`, `baseUrl`) into `~/.gemini/antigravity/im-bridge/config.json` (mode `0600`)
   - Enables the `wechat` channel
   - Adds the scanned owner's `ilink_user_id` to `channels.wechat.allowlist`
   - Sets `state.wechat.auth_status` to `"ok"`

## 3. Configure Codex CLI Backend (Optional)

```bash
# Install MCP server & Skill into Codex CLI (and optionally set workspace/model/default)
$CLI install-codex --workspace "/path/to/repo" --default

# Configure Codex CLI options
$CLI set-codex --workspace "/path/to/repo" --model "gpt-5-codex" --sandbox workspace-write --default

# Verify Codex CLI availability and workspace
$CLI check-codex
```

## 4. Configure OpenAI / Compatible API Backend (Optional)

```bash
# Official OpenAI (add --search on for Responses API Web Search, --default to set default)
$CLI set-openai --api-key "<YOUR_KEY>" --model "gpt-4o-mini"

# OpenAI-compatible proxy / DeepSeek
$CLI set-openai --api-key "<YOUR_KEY>" --base-url "https://api.deepseek.com/v1" --model "deepseek-chat"

# Local Ollama (no API key needed)
$CLI set-openai --base-url "http://localhost:11434/v1" --model "qwen2.5:7b"

# Test connectivity
$CLI check-openai
```

## 5. Run the Background Daemon

- **Inside Antigravity**: Open `[im-bridge](customization://im-bridge)`, click **Enable**, select the default workspace folder and model tier (`flash` recommended), review the pre-approved MCP permissions, and confirm.
- **Standalone (Codex / OpenAI / headless)**:
  ```bash
  $CLI daemon start            # Start detached background daemon
  $CLI daemon status           # Check PID, logs, and service status
  $CLI daemon logs 100         # Inspect recent daemon & bridge logs
  $CLI daemon stop             # Stop daemon gracefully
  $CLI daemon install-service  # Install launchd (macOS) or systemd --user (Linux) auto-start
  ```

## 6. Test Delivery & Chat Commands

- Send a test message (supports `--file <abs-path>` for images/files):
  ```bash
  $CLI test-send "<user_id@im.wechat>" "Hello from WeChat Bridge!"
  ```
- Inbound chat slash commands supported in WeChat:
  - `/menu`, `/start`, or `/help`: show the commands & usage menu (also sent automatically on connect/re-login when `sendMenuOnConnect: true`)
  - `/new` or `/reset`: clear context (Antigravity conversation, Codex thread, and OpenAI history)
  - `/status`: show current backend, session/thread ID or history turns, model, and WeChat login status
  - `/backend [antigravity|codex|openai]`: view or switch backend for this chat
  - `/search [on|off]`: toggle OpenAI Web Search (official Responses API)
  - `/model <name>`: switch model for current backend
- Toggle or preview the auto-popup connection menu:
  ```bash
  $CLI menu show
  $CLI menu on
  $CLI menu off
  ```
