import { isSenderAllowed, loadConfig } from './config.mjs';
import { handleCommand, parseCommand } from './commands.mjs';
import { dispatchToAgent, watchFallbackReply } from './agentapi.mjs';
import { dispatchToCodex } from '../backends/codex.mjs';
import { dispatchToOpenAi } from '../backends/openai.mjs';
import { logger } from './logger.mjs';
import { buildConnectMenu } from './menu.mjs';
import {
  clearSessionConversation,
  getSession,
  loadState,
  updateWechatState,
  upsertSession,
} from './state.mjs';

export function formatInboundPrompt(msg) {
  const lines = [
    `[IM Bridge Inbound | channel=wechat | target=${msg.target} | session=${msg.sessionKey} | sender=${msg.senderId}]`,
  ];
  const body = String(msg.text ?? '').trim();
  if (body) {
    lines.push(body);
  }
  if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
    lines.push('');
    lines.push('[Attachments saved locally:');
    for (const att of msg.attachments) {
      const details = [`kind=${att.kind || 'file'}`];
      if (att.fileName) details.push(`name=${att.fileName}`);
      if (att.mimeType) details.push(`mime=${att.mimeType}`);
      lines.push(`- ${att.path} (${details.join(', ')})`);
    }
    lines.push(']');
  }
  return lines.join('\n');
}

export function createRouter({
  configLoader = loadConfig,
  stateOps = {
    loadState,
    getSession,
    upsertSession,
    clearSessionConversation,
    updateWechatState,
  },
  dispatcher = dispatchToAgent,
  codexDispatcher = dispatchToCodex,
  openaiDispatcher = dispatchToOpenAi,
  fallbackWatcher = watchFallbackReply,
  senders = {},
} = {}) {
  async function handleInboundMessage(msg) {
    const config = configLoader();
    const { senderId, target, sessionKey } = msg;

    if (!isSenderAllowed(config, senderId)) {
      logger.warn('router', 'Blocked message from non-allowlisted sender', { senderId, target });
      return { status: 'denied' };
    }

    const now = Date.now();
    const existing = stateOps.getSession(sessionKey);
    const sessionPatch = {
      channel: 'wechat',
      target,
      lastInboundAt: now,
      lastInboundMsgId: msg.rawId || '',
    };
    if (msg.contextToken) {
      sessionPatch.contextToken = msg.contextToken;
    }
    if (!existing?.model) {
      sessionPatch.model = '';
    }
    const session = stateOps.upsertSession(sessionKey, sessionPatch);

    const parsedCmd = parseCommand(msg.text);
    const send = senders.wechat || senders[msg.channel];

    // If a connect welcome menu was deferred (no 24h window yet), deliver it once on first inbound message.
    const preState = stateOps.loadState();
    if (
      config?.channels?.wechat?.sendMenuOnConnect !== false
      && preState?.wechat?.pending_welcome_menu === true
    ) {
      if (stateOps.updateWechatState) {
        stateOps.updateWechatState({ pending_welcome_menu: false, last_menu_sent_at: Date.now() });
      }
      const isMenuCmd = parsedCmd && (
        parsedCmd.command === '/menu'
        || parsedCmd.command === '/help'
        || parsedCmd.command === '/start'
      );
      if (!isMenuCmd && send) {
        await send({
          target,
          sessionKey,
          text: buildConnectMenu({ config, session, connected: true }),
          contextToken: session.contextToken,
        });
      }
    }

    if (parsedCmd) {
      const state = stateOps.loadState();
      const cmdResult = handleCommand({ parsed: parsedCmd, session, config, state, stateOps });
      if (cmdResult.handled) {
        if (send && cmdResult.replyText) {
          await send({
            target,
            sessionKey,
            text: cmdResult.replyText,
            contextToken: session.contextToken,
          });
        }
        return { status: 'command', command: parsedCmd.command, replyText: cmdResult.replyText };
      }
    }

    const effectiveBackend = session.backend || config.defaultBackend || 'antigravity';
    if (effectiveBackend === 'codex') {
      try {
        const result = await codexDispatcher({ config, session, msg });
        if (result?.threadId && result.threadId !== session.codexThreadId) {
          stateOps.upsertSession(sessionKey, { codexThreadId: result.threadId });
        }
        if (send && result?.replyText) {
          await send({
            target,
            sessionKey,
            text: result.replyText,
            contextToken: session.contextToken,
          });
        }
        return {
          status: 'replied',
          backend: 'codex',
          threadId: result?.threadId || '',
          model: result?.model || '',
          resumed: Boolean(result?.resumed),
        };
      } catch (err) {
        logger.warn('router', 'Codex backend error', { sessionKey, error: err?.message || String(err) });
        if (send) {
          await send({
            target,
            sessionKey,
            text: `Codex 调用失败：${err?.message || String(err)}`,
            contextToken: session.contextToken,
          });
        }
        return {
          status: 'error',
          backend: 'codex',
          error: err?.message || String(err),
        };
      }
    }

    if (effectiveBackend === 'openai') {
      try {
        const result = await openaiDispatcher({ config, session, msg });
        if (Array.isArray(result?.nextHistory)) {
          stateOps.upsertSession(sessionKey, { openaiHistory: result.nextHistory });
        }
        if (send && result?.replyText) {
          await send({
            target,
            sessionKey,
            text: result.replyText,
            contextToken: session.contextToken,
          });
        }
        return {
          status: 'replied',
          backend: 'openai',
          model: result?.model || '',
          apiUsed: result?.apiUsed || '',
          usedSearch: Boolean(result?.usedSearch),
        };
      } catch (err) {
        logger.warn('router', 'OpenAI backend error', { sessionKey, error: err?.message || String(err) });
        if (send) {
          await send({
            target,
            sessionKey,
            text: `OpenAI 调用失败：${err?.message || String(err)}`,
            contextToken: session.contextToken,
          });
        }
        return {
          status: 'error',
          backend: 'openai',
          error: err?.message || String(err),
        };
      }
    }

    const prompt = formatInboundPrompt(msg);
    const model = session.model || process.env.IM_BRIDGE_DEFAULT_MODEL || config.defaultModel || 'flash';
    const title = `WeChat: ${senderId}`;
    const dispatchedAt = Date.now();

    const result = await dispatcher({
      session,
      prompt,
      title,
      model,
    });

    if (result?.conversationId && result.conversationId !== session.conversationId) {
      stateOps.upsertSession(sessionKey, { conversationId: result.conversationId });
    }

    if (send && result?.conversationId) {
      fallbackWatcher({
        conversationId: result.conversationId,
        sessionKey,
        dispatchedAt,
        onFallbackReply: async (replyText) => {
          const latest = stateOps.getSession(sessionKey);
          await send({
            target,
            sessionKey,
            text: replyText,
            contextToken: latest?.contextToken || session.contextToken,
          });
        },
      });
    }

    return {
      status: 'dispatched',
      conversationId: result?.conversationId || '',
      created: Boolean(result?.created),
    };
  }

  return { handleInboundMessage };
}
