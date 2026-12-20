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

export function handleCommand({ parsed, session, config, state, stateOps }) {
  if (!parsed) return { handled: false };

  const { command, args } = parsed;
  const channel = session.channel;
  const defaultModel = process.env.IM_BRIDGE_DEFAULT_MODEL || config.defaultModel || 'flash';

  switch (command) {
    case '/new':
    case '/reset': {
      stateOps.clearSessionConversation(session.sessionKey);
      return {
        handled: true,
        replyText: '已重置当前会话。你的下一条消息将在新的 Antigravity 对话中开始。',
      };
    }

    case '/status': {
      const chCfg = config.channels?.[channel] || {};
      const model = session.model || defaultModel;
      const lines = [
        `IM Bridge 状态 (${channel})`,
        `- 会话 ID: ${session.conversationId || '未创建（发消息时自动创建）'}`,
        `- 模型: ${model}`,
        `- 白名单数量: ${Array.isArray(chCfg.allowlist) ? chCfg.allowlist.length : 0}`,
      ];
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
        const current = session.model || defaultModel;
        return {
          handled: true,
          replyText: `当前模型: ${current}\n用法: /model <flash_lite|flash|pro|model_id>`,
        };
      }
      if (!/^[a-zA-Z0-9._:-]+$/.test(requested)) {
        return {
          handled: true,
          replyText: `无效的模型名称: ${requested}\n示例: /model flash_lite | /model flash | /model pro`,
        };
      }
      stateOps.upsertSession(session.sessionKey, { model: requested });
      return {
        handled: true,
        replyText: `已将当前会话模型切换为: ${requested}`,
      };
    }

    case '/help': {
      return {
        handled: true,
        replyText: [
          '可用指令:',
          '/new 或 /reset — 重置上下文，下一条消息开启新对话',
          '/status — 查看当前会话、模型和渠道状态',
          '/model <name> — 切换模型（如 flash_lite / flash / pro）',
          '/help — 显示此帮助信息',
        ].join('\n'),
      };
    }

    default:
      return { handled: false };
  }
}
