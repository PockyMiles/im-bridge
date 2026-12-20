import { isSenderAllowed, loadConfig } from './config.mjs';
import { handleCommand, parseCommand } from './commands.mjs';
import { dispatchToAgent, watchFallbackReply } from './agentapi.mjs';
import { dispatchToGemini } from '../backends/gemini.mjs';
import { logger } from './logger.mjs';
import {
  clearSessionConversation,
  getSession,
  loadState,
  upsertSession,
} from './state.mjs';

export function formatInboundPrompt(msg) {
  const lines = [
    `[IM Bridge Inbound | channel=${msg.channel} | target=${msg.target} | session=${msg.sessionKey} | sender=${msg.senderId}]`,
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
  },
  dispatcher = dispatchToAgent,
  geminiDispatcher = dispatchToGemini,
  fallbackWatcher = watchFallbackReply,
  senders = {},
} = {}) {
  async function handleInboundMessage(msg) {
    const config = configLoader();
    const { channel, senderId, target, sessionKey } = msg;

    if (!isSenderAllowed(config, channel, senderId)) {
      logger.warn('router', 'Blocked message from non-allowlisted sender', { channel, senderId, target });
      return { status: 'denied' };
    }

    const now = Date.now();
    const existing = stateOps.getSession(sessionKey);
    const sessionPatch = {
      channel,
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
    if (parsedCmd) {
      const state = stateOps.loadState();
      const cmdResult = handleCommand({ parsed: parsedCmd, session, config, state, stateOps });
      if (cmdResult.handled) {
        const send = senders[channel];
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
    const send = senders[channel];

    if (effectiveBackend === 'gemini') {
      try {
        const result = await geminiDispatcher({ config, session, msg });
        if (Array.isArray(result?.nextHistory)) {
          stateOps.upsertSession(sessionKey, { geminiHistory: result.nextHistory });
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
          backend: 'gemini',
          model: result?.model || '',
          usedSearch: Boolean(result?.usedSearch),
        };
      } catch (err) {
        logger.warn('router', 'Gemini backend error', { channel, sessionKey, error: err?.message || String(err) });
        if (send) {
          await send({
            target,
            sessionKey,
            text: `Gemini 调用失败：${err?.message || String(err)}`,
            contextToken: session.contextToken,
          });
        }
        return {
          status: 'error',
          backend: 'gemini',
          error: err?.message || String(err),
        };
      }
    }

    const prompt = formatInboundPrompt(msg);
    const model = session.model || process.env.IM_BRIDGE_DEFAULT_MODEL || config.defaultModel || 'flash';
    const title = `IM Bridge (${channel}): ${senderId}`;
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
