# WeChat Bridge (`im-bridge`)

通过 **腾讯官方 iLink Bot 扫码协议** 将 **微信** 双向接入本机 **Antigravity**、**Codex CLI** 或任意 **OpenAI / OpenAI 兼容 API** 后端。既可作为原生 Antigravity 插件运行，也可脱离 Antigravity 独立托管运行。

## 架构组件

- **Background Daemon (`src/daemon/index.mjs` / `sidecars/im-bridge-daemon/`)**：常驻监听微信 `/ilink/bot/getupdates` 长轮询，执行默认拒绝白名单校验、下载解密媒体附件、解析斜杠指令，并按会话后端路由到：
  - **Antigravity**（`agentapi` + transcript 回退回复）
  - **Codex CLI**（`src/backends/codex.mjs`，调用 `codex exec` / `codex exec resume`，持久化 `codexThreadId`，支持图片附件与沙箱配置）
  - **OpenAI / 兼容 API**（`src/backends/openai.mjs`，零额外依赖，支持 Chat Completions & Responses API + `web_search`、DeepSeek、Ollama、图片/PDF/文本附件）
- **Standalone Daemon Control (`src/core/daemon-ctl.mjs`)**：提供 `daemon start|stop|restart|status|logs` 及 `launchd`（macOS）/ `systemd --user`（Linux）开机自启服务管理。
- **Stdio MCP Server (`src/mcp/server.mjs`，服务名 `im-bridge`)**：
  - `im_bridge_send_message`：向微信主动推送/回复文本、图片或文件
  - `im_bridge_list_sessions`：查看活跃微信会话、Antigravity Conversation ID、Codex Thread ID、OpenAI 上下文轮数及 24 小时会话窗口状态
  - `im_bridge_status`：查看微信与后端配置状态（敏感凭据已脱敏）、登录状态及白名单
  - `im_bridge_manage_allowlist`：管理默认拒绝（default-deny）发件人白名单
- **Always-on Rule (`rules/AGENTS.md`)**、**Portable Setup Skill (`skills/im-bridge/SKILL.md`)** 与 **CLI (`src/cli/index.mjs`)**。

## 快速开始

### 方式 A：作为 Antigravity 插件使用

```bash
git clone https://github.com/PockyMiles/antigravity-im-bridge.git
cd antigravity-im-bridge
npm install
npm test
node src/cli/index.mjs install
```

扫码登录微信并在 Antigravity 插件页启用 `im-bridge`：

```bash
~/.gemini/config/plugins/im-bridge/bin/run-node.sh ~/.gemini/config/plugins/im-bridge/src/cli/index.mjs login-wechat
```

### 方式 B：作为 Codex CLI 桥接使用（脱离 Antigravity）

```bash
git clone https://github.com/PockyMiles/antigravity-im-bridge.git
cd antigravity-im-bridge
npm install

# 1. 注册 Codex MCP Server、安装 Skill 到 ~/.codex/skills/im-bridge，并设为默认后端
./bin/run-node.sh ./src/cli/index.mjs install-codex --workspace "/path/to/your/repo" --default

# 2. 检查本机 Codex CLI 与工作区
./bin/run-node.sh ./src/cli/index.mjs check-codex

# 3. 扫码登录微信（自动启用并把本人加入白名单）
./bin/run-node.sh ./src/cli/index.mjs login-wechat

# 4. 启动独立后台守护进程（或安装系统自启服务）
./bin/run-node.sh ./src/cli/index.mjs daemon start
./bin/run-node.sh ./src/cli/index.mjs daemon install-service  # 可选：macOS launchd / Linux systemd --user
```

常用 Codex 配置参数：

```bash
./bin/run-node.sh ./src/cli/index.mjs set-codex \
  --workspace "/path/to/your/repo" \
  --model "gpt-5-codex" \
  --sandbox workspace-write \
  --full-auto off \
  --default
```

### 配置 OpenAI / 兼容 API 后端（可选）

```bash
# 官方 OpenAI（--search on 启用 Responses API 联网搜索，--default 设为默认后端）
./bin/run-node.sh ./src/cli/index.mjs set-openai --api-key "<YOUR_KEY>" --model "gpt-4o-mini" --search on

# 兼容接口 / 中转 / DeepSeek
./bin/run-node.sh ./src/cli/index.mjs set-openai --api-key "<YOUR_KEY>" --base-url "https://api.deepseek.com/v1" --model "deepseek-chat"

# 本地 Ollama（免密）
./bin/run-node.sh ./src/cli/index.mjs set-openai --base-url "http://localhost:11434/v1" --model "qwen2.5:7b"

# 验证连通性 / 切换默认后端
./bin/run-node.sh ./src/cli/index.mjs check-openai
./bin/run-node.sh ./src/cli/index.mjs backend openai   # 可选: antigravity | codex | openai
```

## 微信内指令与连接菜单

每次微信连接成功（守护进程启动、重新启用或重新扫码登录）后，会自动推送一张精简的使用菜单；若当时 24 小时会话窗口尚未打开，会在你发送下一条消息时补发一次。也可用 CLI 预览或开关：

```bash
./bin/run-node.sh ./src/cli/index.mjs menu show
./bin/run-node.sh ./src/cli/index.mjs menu off  # 或 on
```

常用指令：
- `/menu`、`/start` 或 `/help`：显示指令与使用方法菜单
- `/new` 或 `/reset`：清空当前会话上下文（Antigravity 对话、Codex 线程与 OpenAI 历史）
- `/status`：查看当前后端、会话/线程 ID 或上下文轮数、模型与微信登录状态
- `/backend [antigravity|codex|openai]`：查看或切换当前会话后端
- `/search [on|off]`：开关 OpenAI Web Search 联网搜索
- `/model <name>`：切换当前后端模型（如 `flash`、`pro`、`gpt-5-codex`、`gpt-4o`）

## 安全设计

- **默认拒绝（Default-Deny）白名单**：白名单为空时忽略所有入站消息。
- **凭据最小权限**：微信 `botToken`、OpenAI `apiKey` 和聊天状态均保存在 `~/.gemini/antigravity/im-bridge/`（目录 `0700`，文件 `0600`），状态输出自动脱敏。
- **Codex 沙箱隔离**：默认使用 `--sandbox workspace-write`，仅在指定工作区内读写；可通过 `set-codex --sandbox read-only` 进一步收紧。
