import {
  isCodexConfigured,
  isLocalBaseUrl,
  isOpenAiConfigured,
  resolveCodexBin,
  resolveOpenAiApiKey,
} from './config.mjs';
import { buildConnectMenu } from './menu.mjs';

export function parseCommand(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed.startsWith('/')) return null;
  const parts = trimmed.split(/\s+/);
  const cmd = parts[0].toLowerCase();
  if (!/^\/[a-z][a-z0-9_-]*$/.test(cmd)) return null;
  return {
    command: cmd,
    args: parts.slice(1),
    rawArgs: trimmed.slice(parts[0].length).trim(),
  };
}

function getEffectiveBackend(session, config) {
  return session?.backend || config?.defaultBackend || 'antigravity';
}

function getEffectiveWebSearch(session, config) {
  if (typeof session?.webSearch === 'boolean') return session.webSearch;
  return Boolean(config?.backends?.openai?.webSearch);
}

export function handleCommand({ parsed, session, config, state, stateOps }) {
  if (!parsed) return { handled: false };

  const { command, args } = parsed;
  const defaultAgModel = process.env.IM_BRIDGE_DEFAULT_MODEL || config?.defaultModel || 'flash';
  const cCfg = config?.backends?.codex || {};
  const defaultCodexModel = cCfg.model || 'CLI 默认';
  const oCfg = config?.backends?.openai || {};
  const defaultOpenAiModel = oCfg.model || 'gpt-4o-mini';
  const effectiveBackend = getEffectiveBackend(session, config);

  switch (command) {
    case '/new':
    case '/reset': {
      stateOps.clearSessionConversation(session.sessionKey);
      return {
        handled: true,
        replyText: '已重置当前会话上下文（Antigravity 对话、Codex 线程与 OpenAI 历史均已清空）。你的下一条消息将重新开始。',
      };
    }

    case '/backend': {
      const requested = args[0]?.trim().toLowerCase();
      const configured = isOpenAiConfigured(config);
      const hasKey = Boolean(resolveOpenAiApiKey(config));
      const isLocal = isLocalBaseUrl(oCfg.baseUrl);
      const codexBin = resolveCodexBin(config);
      const codexReady = isCodexConfigured(config);
      if (!requested) {
        return {
          handled: true,
          replyText: [
            `当前后端: ${effectiveBackend}`,
            `- 默认后端: ${config?.defaultBackend || 'antigravity'}`,
            `- Codex 状态: ${codexReady ? `已检测到 (${codexBin})` : '未检测到（请安装 Codex CLI 或运行 set-codex --bin <path>）'}`,
            `- Codex 工作区: ${cCfg.workspace || config?.defaultWorkspace || '(默认当前目录)'}`,
            `- Codex 模型: ${session.codexModel || defaultCodexModel}`,
            `- Codex 沙箱: ${cCfg.fullAuto ? 'full-auto' : (cCfg.sandbox || 'workspace-write')}`,
            `- OpenAI 模型: ${session.openaiModel || defaultOpenAiModel}`,
            `- OpenAI 地址: ${oCfg.baseUrl || 'https://api.openai.com/v1'}`,
            `- OpenAI 状态: ${configured ? (hasKey ? '已配置 API Key' : (isLocal ? '本地免密模式' : '已配置')) : '未配置（运行 set-openai --api-key <KEY>）'}`,
            '用法: /backend antigravity | /backend codex | /backend openai',
          ].join('\n'),
        };
      }
      if (requested !== 'antigravity' && requested !== 'codex' && requested !== 'openai') {
        return {
          handled: true,
          replyText: `不支持的后端: ${requested}\n可用选项: antigravity | codex | openai`,
        };
      }
      if (requested === 'codex' && !codexReady) {
        return {
          handled: true,
          replyText: '无法切换到 codex：未检测到本机 Codex CLI。\n请先安装 Codex CLI，或运行：im-bridge set-codex --bin <CODEX_PATH>',
        };
      }
      if (requested === 'openai' && !configured) {
        return {
          handled: true,
          replyText: '无法切换到 openai：尚未配置 OpenAI API Key。\n请在终端运行：im-bridge set-openai --api-key <YOUR_KEY>',
        };
      }
      stateOps.upsertSession(session.sessionKey, { backend: requested });
      if (requested === 'codex') {
        return {
          handled: true,
          replyText: `已将当前会话后端切换为: codex（模型: ${session.codexModel || defaultCodexModel}）`,
        };
      }
      return {
        handled: true,
        replyText: `已将当前会话后端切换为: ${requested}${requested === 'openai' ? `（模型: ${session.openaiModel || defaultOpenAiModel}）` : ''}`,
      };
    }

    case '/search': {
      const requested = args[0]?.trim().toLowerCase();
      const current = getEffectiveWebSearch(session, config);
      if (!requested) {
        return {
          handled: true,
          replyText: `OpenAI Web Search 联网搜索当前: ${current ? '已开启' : '已关闭'}\n用法: /search on | /search off`,
        };
      }
      if (requested !== 'on' && requested !== 'off') {
        return {
          handled: true,
          replyText: '用法: /search on | /search off',
        };
      }
      const nextVal = requested === 'on';
      stateOps.upsertSession(session.sessionKey, { webSearch: nextVal });
      return {
        handled: true,
        replyText: `已${nextVal ? '开启' : '关闭'} OpenAI Web Search 联网搜索（官方 Responses API 或支持搜索的模型生效）。`,
      };
    }

    case '/status': {
      const wxCfg = config?.channels?.wechat || {};
      const lines = [
        'WeChat Bridge 状态',
        `- 后端: ${effectiveBackend}`,
      ];
      if (effectiveBackend === 'codex') {
        lines.push(`- Codex 线程 ID: ${session.codexThreadId || '未创建（发消息时自动创建）'}`);
        lines.push(`- Codex 模型: ${session.codexModel || defaultCodexModel}`);
        lines.push(`- 工作区: ${cCfg.workspace || config?.defaultWorkspace || '(默认当前目录)'}`);
        lines.push(`- 沙箱: ${cCfg.fullAuto ? 'full-auto' : (cCfg.sandbox || 'workspace-write')}`);
      } else if (effectiveBackend === 'openai') {
        const oModel = session.openaiModel || defaultOpenAiModel;
        const turns = Math.floor((Array.isArray(session.openaiHistory) ? session.openaiHistory.length : 0) / 2);
        lines.push(`- OpenAI 模型: ${oModel}`);
        lines.push(`- 上下文轮数: ${turns}`);
        lines.push(`- 联网搜索: ${getEffectiveWebSearch(session, config) ? '开启' : '关闭'}`);
      } else {
        const model = session.model || defaultAgModel;
        lines.push(`- 会话 ID: ${session.conversationId || '未创建（发消息时自动创建）'}`);
        lines.push(`- 模型: ${model}`);
      }
      lines.push(`- 白名单数量: ${Array.isArray(wxCfg.allowlist) ? wxCfg.allowlist.length : 0}`);
      lines.push(`- 微信登录状态: ${state.wechat?.auth_status || 'unknown'}`);
      return {
        handled: true,
        replyText: lines.join('\n'),
      };
    }

    case '/model': {
      const requested = args[0]?.trim();
      if (!requested) {
        let current = session.model || defaultAgModel;
        if (effectiveBackend === 'codex') {
          current = session.codexModel || defaultCodexModel;
        } else if (effectiveBackend === 'openai') {
          current = session.openaiModel || defaultOpenAiModel;
        }
        return {
          handled: true,
          replyText: `当前模型 (${effectiveBackend}): ${current}\n用法: /model <model_name>`,
        };
      }
      if (!/^[a-zA-Z0-9._:/-]+$/.test(requested)) {
        return {
          handled: true,
          replyText: `无效的模型名称: ${requested}`,
        };
      }
      if (effectiveBackend === 'codex') {
        stateOps.upsertSession(session.sessionKey, { codexModel: requested });
        return {
          handled: true,
          replyText: `已将当前会话 Codex 模型切换为: ${requested}`,
        };
      }
      if (effectiveBackend === 'openai') {
        stateOps.upsertSession(session.sessionKey, { openaiModel: requested });
        return {
          handled: true,
          replyText: `已将当前会话 OpenAI 模型切换为: ${requested}`,
        };
      }
      stateOps.upsertSession(session.sessionKey, { model: requested });
      return {
        handled: true,
        replyText: `已将当前会话 Antigravity 模型切换为: ${requested}`,
      };
    }

    case '/menu':
    case '/start':
    case '/help': {
      return {
        handled: true,
        replyText: buildConnectMenu({ config, session, connected: false }),
      };
    }

    default:
      return { handled: false };
  }
}
