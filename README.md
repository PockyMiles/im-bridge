# Antigravity WeChat Bridge (`im-bridge`)

原生 Antigravity 插件，通过 **腾讯官方 iLink Bot 扫码协议** 将你的本机 Antigravity Agent 双向接入 **微信**。

## 架构组件

- **Background Sidecar Daemon (`sidecars/im-bridge-daemon/`)**：常驻监听微信 `/ilink/bot/getupdates` 长轮询，执行默认拒绝白名单校验、下载解密媒体附件、解析 `/new` `/status` `/model` `/help` 指令，并通过 `agentapi` 路由到真实的 Antigravity 对话（附带 transcript 回退回复机制）。
- **Stdio MCP Server (`src/mcp/server.mjs`，服务名 `im-bridge`)**：
  - `im_bridge_send_message`：向微信主动推送/回复文本、图片或文件
  - `im_bridge_list_sessions`：查看活跃微信会话、映射的 Antigravity Conversation ID 及 24 小时会话窗口状态
  - `im_bridge_status`：查看微信配置状态（token 已脱敏）、登录状态及白名单
  - `im_bridge_manage_allowlist`：管理默认拒绝（default-deny）发件人白名单
- **Always-on Rule (`rules/AGENTS.md`)**：指导 Agent 在处理 `[IM Bridge Inbound | ...]` 消息时调用 `im_bridge_send_message` 返回简洁、适合手机阅读的回复与附件。
- **Setup Skill (`skills/im-bridge/SKILL.md`) & CLI (`src/cli/index.mjs`)**：提供微信扫码登录、白名单管理、测试发送与安装命令。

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

### 3. 在 Antigravity 中启用插件

因为包含带参数与权限声明的 Sidecar，插件默认处于 **Disabled** 状态。请打开 Antigravity 插件页启用 `im-bridge`：

- 选择默认允许微信会话访问的工作区目录（`default_workspace`）
- 选择默认模型档位（`default_model`，推荐 `flash`）
- 确认预授权的 `im-bridge` MCP 工具

## 聊天指令

在微信对话中直接发送：
- `/new` 或 `/reset`：清空会话映射，下一条消息开启全新的 Antigravity 对话
- `/status`：查看当前会话 ID、模型与微信登录状态
- `/model <flash_lite|flash|pro|model_id>`：切换当前会话的模型
- `/help`：显示可用指令

## 安全设计

- **默认拒绝（Default-Deny）白名单**：白名单为空时忽略所有入站消息。
- **凭据最小权限**：运行时状态与凭据独立保存在 `~/.gemini/antigravity/im-bridge/`（目录 `0700`，`config.json` / `state.json` 权限 `0600`），不会写入插件源码或仓库。
