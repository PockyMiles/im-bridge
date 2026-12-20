import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { logger } from './logger.mjs';
import { getSession } from './state.mjs';

const execFileAsync = promisify(execFile);
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function resolveAgentApiBin() {
  if (process.env.AGENTAPI_BIN && fs.existsSync(process.env.AGENTAPI_BIN)) {
    return process.env.AGENTAPI_BIN;
  }
  const homeBin = path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'agentapi');
  if (fs.existsSync(homeBin)) {
    return homeBin;
  }
  return 'agentapi';
}

async function callConversationService(method, body) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) return null;

  const res = await fetch(`http://${addr}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) return null;
  return res.json();
}

export async function findConversationByTitle(title) {
  try {
    const data = await callConversationService('ListConversations', { pageSize: 20, includeArchived: false });
    const convs = data?.conversations || [];
    const match = convs.find((c) => c.annotations?.title === title || c.state?.summary === title);
    return match?.id || '';
  } catch {
    return '';
  }
}

export async function dispatchToAgent({ session, prompt, title, model, dryRun = false }) {
  const bin = resolveAgentApiBin();
  const chosenModel = model || session?.model || process.env.IM_BRIDGE_DEFAULT_MODEL || 'flash';

  if (dryRun) {
    return { conversationId: session?.conversationId || 'dry-run-conversation-id', created: !session?.conversationId };
  }

  // Attempt existing conversation first.
  if (session?.conversationId) {
    const args = [
      'send-message',
      '--as-user',
      `--model=${chosenModel}`,
      session.conversationId,
      prompt,
    ];
    try {
      const { stdout, stderr } = await execFileAsync(bin, args, { maxBuffer: 4 * 1024 * 1024, timeout: 30_000 });
      logger.info('agentapi', 'Dispatched follow-up message', {
        conversationId: session.conversationId,
        model: chosenModel,
        output: `${stdout}${stderr}`.trim().slice(0, 200),
      });
      return { conversationId: session.conversationId, created: false };
    } catch (err) {
      logger.warn('agentapi', 'send-message failed, falling back to new-conversation', {
        conversationId: session.conversationId,
        error: err.message,
      });
    }
  }

  const uniqueTitle = title || `IM Bridge: ${session?.sessionKey || 'chat'}`;
  const args = [
    'new-conversation',
    `--model=${chosenModel}`,
    `--title=${uniqueTitle}`,
    '--',
    prompt,
  ];
  const { stdout, stderr } = await execFileAsync(bin, args, { maxBuffer: 4 * 1024 * 1024, timeout: 30_000 });
  const combined = `${stdout}\n${stderr}`;
  let conversationId = combined.match(UUID_RE)?.[0] || '';
  if (!conversationId) {
    conversationId = await findConversationByTitle(uniqueTitle);
  }
  logger.info('agentapi', 'Created new conversation', {
    conversationId: conversationId || '(unknown)',
    title: uniqueTitle,
    model: chosenModel,
  });
  return { conversationId, created: true };
}

export function extractLatestAssistantReply(conversationId, dispatchedAtMs = 0) {
  if (!conversationId) return '';
  const transcriptPath = path.join(
    os.homedir(),
    '.gemini',
    'antigravity',
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );
  if (!fs.existsSync(transcriptPath)) return '';

  try {
    const lines = fs.readFileSync(transcriptPath, 'utf8').trim().split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      const role = rec.role || rec.type || rec.speaker;
      if (role !== 'assistant' && role !== 'model' && role !== 'AGENT') continue;
      if (dispatchedAtMs && rec.timestamp) {
        const ts = Date.parse(rec.timestamp);
        if (!Number.isNaN(ts) && ts < dispatchedAtMs - 1000) break;
      }
      const text = typeof rec.content === 'string'
        ? rec.content
        : typeof rec.text === 'string'
          ? rec.text
          : '';
      if (text.trim()) return text.trim();
    }
  } catch {
    // Ignore transcript read errors.
  }
  return '';
}

export function watchFallbackReply({
  conversationId,
  sessionKey,
  dispatchedAt,
  onFallbackReply,
  pollIntervalMs = 3000,
  timeoutMs = 180_000,
}) {
  if (!conversationId || !process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN) {
    return { cancel: () => {} };
  }

  let cancelled = false;
  let timer = null;
  const startedAt = Date.now();

  const stop = () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
  };

  const tick = async () => {
    if (cancelled) return;
    if (Date.now() - startedAt > timeoutMs) {
      logger.warn('fallback', 'Timed out waiting for conversation reply', { conversationId, sessionKey });
      return;
    }

    const session = getSession(sessionKey);
    if (session && (session.lastOutboundAt || 0) >= dispatchedAt) {
      return; // Agent already replied via MCP tool.
    }

    try {
      const data = await callConversationService('GetConversation', { conversationId });
      const runState = data?.state?.runState || data?.conversation?.state?.runState || '';
      const elapsed = Date.now() - startedAt;

      if (runState === 'RUN_STATE_IDLE' && elapsed >= 2000) {
        // Re-check outbound timestamp right before sending fallback.
        const latestSession = getSession(sessionKey);
        if (latestSession && (latestSession.lastOutboundAt || 0) >= dispatchedAt) {
          return;
        }
        const reply = extractLatestAssistantReply(conversationId, dispatchedAt);
        if (reply) {
          logger.info('fallback', 'Sending fallback reply from transcript', { conversationId, sessionKey });
          await onFallbackReply(reply);
        }
        return;
      }
    } catch (err) {
      logger.warn('fallback', 'Error polling conversation state', { conversationId, error: err.message });
    }

    if (!cancelled) {
      timer = setTimeout(tick, pollIntervalMs);
      timer.unref?.();
    }
  };

  timer = setTimeout(tick, pollIntervalMs);
  timer.unref?.();

  return { cancel: stop };
}
