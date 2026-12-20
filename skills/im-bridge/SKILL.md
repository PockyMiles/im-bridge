---
name: im-bridge
description: Set up, authenticate, check status, manage allowlists, and send test messages for the WeChat Bridge Antigravity plugin (WeChat iLink Bot QR login).
---

# WeChat Bridge Setup & Operations Runbook

Use this skill when the user wants to connect Antigravity to **WeChat** (via Tencent's official iLink Bot QR protocol), inspect status, manage allowlists, or troubleshoot message delivery.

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
- `config.channels.wechat`: `enabled`, `hasBotToken`, `allowlist`
- `wechat.auth_status`: `unconfigured`, `ok`, or `expired`
- `sessions`: mapped Antigravity conversations and `wechatWindowActive` (24h window status)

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

Note: WeChat iLink is **DM-only** and requires the user to send a message first to open a **24-hour reply window** (`context_token`). If `errcode -14` occurs later, re-run `login-wechat`.

## 3. Enable the Background Daemon

Because `im-bridge` bundles the `im-bridge-daemon` sidecar with requested workspace/MCP permissions, it starts **Disabled** in Antigravity. Direct the user to open:

`[im-bridge](customization://im-bridge)`

Click **Enable**, select the default workspace folder and model tier (`flash` recommended), review the pre-approved MCP permissions, and confirm. The daemon automatically picks up changes to `~/.gemini/antigravity/im-bridge/config.json`.

## 4. Test Delivery & Allowlist Management

- Send a test message (supports `--file <abs-path>` for images/files):
  ```bash
  ~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs test-send "<user_id@im.wechat>" "Hello from Antigravity!"
  ```
- Manage allowlist via CLI (`allowlist list|add|remove [id]`) or MCP tool `im_bridge_manage_allowlist`.
- Inbound chat slash commands supported in WeChat:
  - `/new` or `/reset`: start a fresh Antigravity conversation
  - `/status`: show current session ID, model, and WeChat login status
  - `/model <flash_lite|flash|pro|model_id>`: switch model tier for that chat
  - `/help`: list commands
