---
name: im-bridge
description: Set up, authenticate, check status, manage allowlists, and send test messages for the IM Bridge Antigravity plugin (WeChat iLink Bot QR login and macOS iMessage).
---

# IM Bridge Setup & Operations Runbook

Use this skill when the user wants to connect Antigravity to **WeChat** (via Tencent's official iLink Bot QR protocol) or **macOS iMessage** (`~/Library/Messages/chat.db` + `Messages.app`), inspect status, manage allowlists, or troubleshoot message delivery.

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
- `config.channels.wechat`: enabled, `hasBotToken`, `allowlist`
- `wechat.auth_status`: `unconfigured`, `ok`, or `expired`
- `config.channels.imessage`: enabled, `allowlist`
- `imessage.dbAccess.ok`: whether `chat.db` is readable
- `sessions`: mapped Antigravity conversations and WeChat 24h window status

## 2. WeChat Login (Official iLink QR Code)

1. Run the QR login command (in the foreground or short wait):
   ```bash
   ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs login-wechat
   ```
2. Show the user the generated QR code image at `~/.gemini/antigravity/im-bridge/wechat-qr.png` (and/or the terminal QR output) and ask them to scan it with WeChat and confirm on their phone.
3. Once confirmed, `login-wechat` automatically:
   - Saves credentials (`botToken`, `botId`, `ownerUserId`, `baseUrl`) into `~/.gemini/antigravity/im-bridge/config.json` (mode `0600`)
   - Enables the `wechat` channel
   - Adds the scanned owner's `ilink_user_id` to `channels.wechat.allowlist`
   - Sets `state.wechat.auth_status` to `"ok"`

Note: WeChat iLink is **DM-only** and requires the user to send a message first to open a **24-hour reply window** (`context_token`). If `errcode -14` occurs later, re-run `login-wechat`.

## 3. macOS iMessage Setup

1. Verify macOS permissions:
   ```bash
   ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs check-imessage
   ```
   - If `dbAccess.ok` is `false`, instruct the user to grant **Full Disk Access** (`系统设置 -> 隐私与安全性 -> 完全磁盘访问权限`) to Antigravity / Terminal.
   - If `automation.ok` is `false`, instruct the user to allow **Automation** control of `Messages.app` (`系统设置 -> 隐私与安全性 -> 自动化`).
2. Add trusted phone numbers or Apple ID emails to the default-deny allowlist:
   ```bash
   ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs allowlist add imessage "+8613800138000"
   ```
3. Enable the iMessage channel:
   ```bash
   ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs enable imessage
   ```

## 4. Enable the Background Daemon

Because `im-bridge` bundles the `im-bridge-daemon` sidecar with requested workspace/MCP permissions, it starts **Disabled** in Antigravity. Direct the user to open:

`[im-bridge](customization://im-bridge)`

Click **Enable**, select the default workspace folder and model tier (`flash` recommended), review the pre-approved MCP permissions, and confirm. The daemon automatically picks up changes to `~/.gemini/antigravity/im-bridge/config.json`.

## 5. Direct Gemini API Backend (Optional)

IM Bridge supports switching between the local **Antigravity** backend and a direct **Gemini API** backend (multi-turn context, multimodal image/PDF/file input, and Google Search Grounding):

```bash
# Configure Gemini API key (add --default to make Gemini the default backend)
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs set-gemini --api-key "<YOUR_GEMINI_API_KEY>" --model "gemini-2.5-flash" --search on

# Verify API connectivity
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs check-gemini

# View or change default backend
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs backend gemini
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs backend antigravity
```

## 6. Test Delivery & Allowlist Management

- Send a test message (supports `--file <abs-path>` for images/files):
  ```bash
  ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs test-send imessage "+8613800138000" "Hello from Antigravity!"
  ```
- Manage allowlist via CLI (`allowlist list|add|remove <wechat|imessage> [id]`) or MCP tool `im_bridge_manage_allowlist`.
- Inbound chat slash commands supported in WeChat & iMessage:
  - `/new` or `/reset`: clear session context (both Antigravity conversation & Gemini history)
  - `/status`: show current backend, session ID / history turns, model, and search/auth status
  - `/backend [antigravity|gemini]`: switch or inspect backend for this chat
  - `/search [on|off]`: toggle Google Search Grounding (Gemini backend)
  - `/model <flash_lite|flash|pro|model_id>`: switch model for this chat
  - `/help`: list commands
