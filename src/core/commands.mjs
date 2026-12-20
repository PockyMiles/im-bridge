import { resolveGeminiApiKey } from './config.mjs';
import { resolveGeminiModel } from '../backends/gemini.mjs';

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

function getEffectiveSearch(session, config) {
  if (typeof session?.googleSearch === 'boolean') return session.googleSearch;
  return config?.backends?.gemini?.googleSearch !== false;
}

export function handleCommand({ parsed, session, config, state, stateOps }) {
  if (!parsed) return { handled: false };

  const { command, args } = parsed;
  const channel = session.channel;
  const defaultAgModel = process.env.IM_BRIDGE_DEFAULT_MODEL || config?.defaultModel || 'flash';
  const defaultGeminiModel = config?.backends?.gemini?.model || 'gemini-2.5-flash';
  const effectiveBackend = getEffectiveBackend(session, config);

  switch (command) {
    case '/new':
    case '/reset': {
      stateOps.clearSessionConversation(session.sessionKey);
      return {
        handled: true,
        replyText: '已重置当前会话上下文（Antigravity 对话与 Gemini 历史均已清空）。你的下一条消息将重新开始。',
      };
    }

    case '/backend': {
      const requested = args[0]?.trim().toLowerCase();
      const hasGeminiKey = Boolean(resolveGeminiApiKey(config));
      if (!requested) {
        return {
          handled: true,
          replyText: [
            `当前后端: ${effectiveBackend}`,
            `- 默认后端: ${config?.defaultBackend || 'antigravity'}`,
            `- Gemini API Key: ${hasGeminiKey ? '已配置' : '未配置（运行 set-gemini --api-key <KEY>）'}`,
            '用法: /backend antigravity | /backend gemini',
          ].join('\n'),
        };
      }
      if (requested !== 'antigravity' && requested !== 'gemini') {
        return {
          handled: true,
          replyText: `不支持的后端: ${requested}\n可用选项: antigravity | gemini`,
        };
      }
      if (requested === 'gemini' && !hasGeminiKey) {
        return {
          handled: true,
          replyText: '无法切换到 gemini：尚未配置 Gemini API Key。\n请在终端运行：im-bridge set-gemini --api-key <YOUR_KEY>',
        };
      }
      stateOps.upsertSession(session.sessionKey, { backend: requested });
      return {
        handled: true,
        replyText: `已将当前会话后端切换为: ${requested}${requested === 'gemini' ? `（模型: ${resolveGeminiModel(session.geminiModel, defaultGeminiModel)}）` : ''}`,
      };
    }

    case '/search': {
      const requested = args[0]?.trim().toLowerCase();
      const current = getEffectiveSearch(session, config);
      if (!requested) {
        return {
          handled: true,
          replyText: `Google Search 联网搜索（Gemini 后端）当前: ${current ? '已开启' : '已关闭'}\n用法: /search on | /search off`,
        };
      }
      if (requested !== 'on' && requested !== 'off') {
        return {
          handled: true,
          replyText: '用法: /search on | /search off',
        };
      }
      const nextVal = requested === 'on';
      stateOps.upsertSession(session.sessionKey, { googleSearch: nextVal });
      return {
        handled: true,
        replyText: `已${nextVal ? '开启' : '关闭'} Google Search 联网搜索（Gemini 后端生效）。`,
      };
    }

    case '/status': {
      const chCfg = config?.channels?.[channel] || {};
      const lines = [
        `IM Bridge 状态 (${channel})`,
        `- 后端: ${effectiveBackend}`,
      ];
      if (effectiveBackend === 'gemini') {
        const gModel = resolveGeminiModel(session.geminiModel, defaultGeminiModel);
        const turns = Math.floor((Array.isArray(session.geminiHistory) ? session.geminiHistory.length : 0) / 2);
        lines.push(`- Gemini 模型: ${gModel}`);
        lines.push(`- 上下文轮数: ${turns}`);
        lines.push(`- 联网搜索: ${getEffectiveSearch(session, config) ? '开启' : '关闭'}`);
      } else {
        const model = session.model || defaultAgModel;
        lines.push(`- 会话 ID: ${session.conversationId || '未创建（发消息时自动创建）'}`);
        lines.push(`- 模型: ${model}`);
      }
      lines.push(`- 白名单数量: ${Array.isArray(chCfg.allowlist) ? chCfg.allowlist.length : 0}`);
      if (channel === 'wechat') {
        lines.push(`- 微信登录状态: ${state.wechat?.auth_status || 'unknown'}`);
      }
      return {
        handled: true,
        replyText: lines.join('\n'),
      };
    }

    case '/model': {
      const requested = args[0]?.trim();
      if (!requested) {
        const current = effectiveBackend === 'gemini'
          ? resolveGeminiModel(session.geminiModel, defaultGeminiModel)
          : (session.model || defaultAgModel);
        return {
          handled: true,
          replyText: `当前模型 (${effectiveBackend}): ${current}\n用法: /model <flash_lite|flash|pro|model_id>`,
        };
      }
      if (!/^[a-zA-Z0-9._:-]+$/.test(requested)) {
        return {
          handled: true,
          replyText: `无效的模型名称: ${requested}\n示例: /model flash_lite | /model flash | /model pro`,
        };
      }
      if (effectiveBackend === 'gemini') {
        const resolved = resolveGeminiModel(requested, defaultGeminiModel);
        stateOps.upsertSession(session.sessionKey, { geminiModel: resolved });
        return {
          handled: true,
          replyText: `已将当前会话 Gemini 模型切换为: ${resolved}`,
        };
      }
      stateOps.upsertSession(session.sessionKey, { model: requested });
      return {
        handled: true,
        replyText: `已将当前会话 Antigravity 模型切换为: ${requested}`,
      };
    }

    case '/help': {
      return {
        handled: true,
        replyText: [
          '可用指令:',
          '/new 或 /reset — 重置当前会话上下文',
          '/status — 查看当前后端、会话、模型和渠道状态',
          '/backend [antigravity|gemini] — 切换或查看当前后端',
          '/search [on|off] — 开关 Google Search 联网搜索（Gemini 后端）',
          '/model <name> — 切换模型（如 flash_lite / flash / pro）',
          '/help — 显示此帮助信息',
        ].join('\n'),
      };
    }

    default:
      return { handled: false };
  }
}
