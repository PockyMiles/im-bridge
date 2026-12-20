# Antigravity IM Bridge (`im-bridge`)

原生 Antigravity 插件，将你的本机 Antigravity Agent 双向接入 **微信（腾讯官方 iLink Bot 扫码协议）** 和 **macOS iMessage（`~/Library/Messages/chat.db` + `Messages.app`）**。

## 架构组件

- **Background Sidecar Daemon (`sidecars/im-bridge-daemon/`)**：常驻监听微信 `/ilink/bot/getupdates` 长轮询与 iMessage `chat.db`，执行白名单校验、下载媒体附件、解析 `/new` `/status` `/model` `/help` 指令，并通过 `agentapi` 路由到真实的 Antigravity 对话（附带回退回复机制）。
- **Stdio MCP Server (`src/mcp/server.mjs`，服务名 `im-bridge`)**：
  - `im_bridge_send_message`：向微信或 iMessage 主动推送/回复文本、图片或文件
  - `im_bridge_list_sessions`：查看活跃会话、映射的 Antigravity Conversation ID 及微信 24 小时会话窗口状态
  - `im_bridge_status`：查看渠道状态（token 已脱敏）、iMessage 数据库权限及白名单
  - `im_bridge_manage_allowlist`：管理默认拒绝（default-deny）发件人白名单
- **Always-on Rule (`rules/AGENTS.md`)**：指导 Agent 在处理 `[IM Bridge Inbound | ...]` 消息时调用 `im_bridge_send_message` 返回简洁、适合手机阅读的回复与附件。
- **Setup Skill (`skills/im-bridge/SKILL.md`) & CLI (`src/cli/index.mjs`)**：提供微信扫码登录、iMessage 权限检测、白名单管理、测试发送与安装命令。

## 快速开始

### 1. 安装插件

```bash
git clone https://github.com/PockyMiles/antigravity-im-bridge.git
cd antigravity-im-bridge
npm install
npm test
node src/cli/index.mjs install
```

如需拷贝安装而非软链：

```bash
node src/cli/index.mjs install --copy
```

> `mcp_config.json` 会通过 `$HOME/.gemini/config/plugins/im-bridge` 自动解析当前用户目录，无需手动修改路径。

### 2. 登录微信（官方 iLink Bot 扫码协议）

```bash
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs login-wechat
```

使用手机微信扫描终端二维码或打开 `~/.gemini/antigravity/im-bridge/wechat-qr.png`。登录成功后会自动：
- 将凭据写入 `~/.gemini/antigravity/im-bridge/config.json`（权限 `0600`）
- 启用微信渠道
- 将你的微信号加入 `channels.wechat.allowlist`

> 说明：iLink 协议仅支持私聊（DM），且微信限制需先由用户发消息建立 24 小时会话窗口（`context_token`）。若 token 过期（`errcode -14`），重新执行 `login-wechat` 即可。

### 3. 配置 macOS iMessage

```bash
# 检查 chat.db 完全磁盘访问权限与 Messages.app 自动化权限
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs check-imessage

# 添加允许触发 Agent 的手机号或 Apple ID 邮箱
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs allowlist add imessage "+8613800138000"

# 启用 iMessage 渠道
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs enable imessage
```

首次启动时会自动将 `imessage.last_rowid` 初始化为当前 `MAX(ROWID)`，**不会**重放历史消息。如需给自己发消息测试，可在 `config.json` 将 `allowSelfChat` 设为 `true`，并用前缀 `@ag ` 触发（内建防回环检测）。

### 4. 配置直连 Gemini API 后端（可选）

除了默认的本机 **Antigravity** 后端，还可以接入直连 **Gemini API** 后端（支持多轮上下文、图片/PDF/文件原生多模态理解、Google Search 联网搜索）：

```bash
# 配置 Gemini API Key（加 --default 可设为默认后端）
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs set-gemini --api-key "<YOUR_GEMINI_API_KEY>" --model "gemini-2.5-flash" --search on

# 测试连通性
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs check-gemini

# 查看或切换全局默认后端
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs backend gemini
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs backend antigravity
```

### 5. 在 Antigravity 中启用插件

因为包含带参数与权限声明的 Sidecar，插件默认处于 **Disabled** 状态。请打开 Antigravity 插件页启用 `im-bridge`：

- 选择默认允许 IM 会话访问的工作区目录（`default_workspace`）
- 选择默认模型档位（`default_model`，推荐 `flash`）
- 确认预授权的 `im-bridge` MCP 工具

## 聊天指令

在微信或 iMessage 对话中直接发送：
- `/new` 或 `/reset`：清空会话上下文（Antigravity 对话与 Gemini 历史）
- `/status`：查看当前后端、会话 ID / 历史轮数、模型与渠道状态
- `/backend [antigravity|gemini]`：查看或切换当前会话后端
- `/search [on|off]`：开关 Google Search 联网搜索（Gemini 后端）
- `/model <flash_lite|flash|pro|model_id>`：切换当前会话的模型
- `/help`：显示可用指令

## 安全设计

- **默认拒绝（Default-Deny）白名单**：白名单为空时忽略所有入站消息。
- **凭据最小权限**：运行时状态与凭据独立保存在 `~/.gemini/antigravity/im-bridge/`（目录 `0700`，`config.json` / `state.json` 权限 `0600`），不会写入插件源码或仓库。
- **防命令注入**：iMessage 通过 `osascript` 的 `on run argv` 传参，绝不将消息内容拼接进 AppleScript 源码。
- **防回环**：记录机器人最近发送的 iMessage（最多 50 条），避免自聊模式无限循环。
