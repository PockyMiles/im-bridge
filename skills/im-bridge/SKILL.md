---
name: im-bridge
description: Set up, authenticate, check status, configure OpenAI / compatible API backends, manage allowlists, and send test messages for the WeChat Bridge Antigravity plugin (WeChat iLink Bot QR login).
---

# WeChat Bridge Setup & Operations Runbook

Use this skill when the user wants to connect **WeChat** (via Tencent's official iLink Bot QR protocol) to **Antigravity** or an **OpenAI / OpenAI-compatible API** backend, inspect status, manage allowlists, or troubleshoot message delivery.

All CLI commands run via the installed launcher:

```bash
CLI="~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs"
```

## 1. Check Current Status

Run:

```bash
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs status
```

Inspect:
- `config.defaultBackend`: `antigravity` or `openai`
- `config.backends.openai`: `baseUrl`, `model`, `apiMode`, `webSearch`, `hasApiKey`
- `config.channels.wechat`: `enabled`, `hasBotToken`, `allowlist`
- `wechat.auth_status`: `unconfigured`, `ok`, or `expired`
- `sessions`: mapped Antigravity conversations, `openaiHistoryTurns`, and `wechatWindowActive` (24h window status)

## 2. WeChat Login (Official iLink QR Code)

1. Run the QR login command:
   ```bash
   ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs login-wechat
   ```
2. Show the user the generated QR code image at `~/.gemini/antigravity/im-bridge/wechat-qr.png` (and/or the terminal QR output) and ask them to scan it with WeChat and confirm on their phone.
3. Once confirmed, `login-wechat` automatically:
   - Saves credentials (`botToken`, `botId`, `ownerUserId`, `baseUrl`) into `~/.gemini/antigravity/im-bridge/config.json` (mode `0600`)
   - Enables the `wechat` channel
   - Adds the scanned owner's `ilink_user_id` to `channels.wechat.allowlist`
   - Sets `state.wechat.auth_status` to `"ok"`

## 3. Configure OpenAI / Compatible API Backend (Optional)

```bash
# Official OpenAI (add --search on for Responses API Web Search, --default to set default)
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs set-openai --api-key "<YOUR_KEY>" --model "gpt-4o-mini"

# OpenAI-compatible proxy / DeepSeek
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs set-openai --api-key "<YOUR_KEY>" --base-url "https://api.deepseek.com/v1" --model "deepseek-chat"

# Local Ollama (no API key needed)
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs set-openai --base-url "http://localhost:11434/v1" --model "qwen2.5:7b"

# Test connectivity
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs check-openai
```

## 4. Enable the Background Daemon

Because `im-bridge` bundles the `im-bridge-daemon` sidecar with requested workspace/MCP permissions, it starts **Disabled** in Antigravity. Direct the user to open:

`[im-bridge](customization://im-bridge)`

Click **Enable**, select the default workspace folder and model tier (`flash` recommended), review the pre-approved MCP permissions, and confirm. The daemon automatically picks up changes to `~/.gemini/antigravity/im-bridge/config.json`.

## 5. Test Delivery & Chat Commands

- Send a test message (supports `--file <abs-path>` for images/files):
  ```bash
  ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs test-send "<user_id@im.wechat>" "Hello from Antigravity!"
  ```
- Inbound chat slash commands supported in WeChat:
  - `/menu`, `/start`, or `/help`: show the commands & usage menu (also sent automatically on connect/re-login when `sendMenuOnConnect: true`)
  - `/new` or `/reset`: clear context (both Antigravity conversation & OpenAI history)
  - `/status`: show current backend, session ID / history turns, model, and WeChat login status
  - `/backend [antigravity|openai]`: view or switch backend for this chat
  - `/search [on|off]`: toggle OpenAI Web Search (official Responses API)
  - `/model <name>`: switch model for current backend
- Toggle or preview the auto-popup connection menu:
  ```bash
  ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs menu show
  ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs menu on
  ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs menu off
  ```
