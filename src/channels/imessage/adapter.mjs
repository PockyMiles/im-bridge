import fs from 'node:fs';
import path from 'node:path';
import { getMediaDir, loadConfig } from '../../core/config.mjs';
import { logger } from '../../core/logger.mjs';
import {
  isRecentlySentByBot,
  loadState,
  recordOutboundMessage,
  updateIMessageState,
} from '../../core/state.mjs';
import { fetchNewMessages, getDefaultChatDbPath, getMaxRowId } from './db.mjs';
import { sendIMessageFile, sendIMessageText } from './sender.mjs';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.bmp']);

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    timer.unref?.();
  });
}

function stageInboundAttachment(att) {
  const mediaDir = getMediaDir('inbound');
  const ext = path.extname(att.transferName || att.path).toLowerCase();
  const kind = IMAGE_EXTENSIONS.has(ext) || att.mimeType?.startsWith('image/') ? 'image' : 'file';
  const safeName = path.basename(att.transferName || att.path).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
  const destPath = path.join(mediaDir, `im_${Date.now()}_${safeName}`);
  try {
    if (fs.existsSync(att.path)) {
      fs.copyFileSync(att.path, destPath);
      fs.chmodSync(destPath, 0o600);
      return { path: destPath, kind, fileName: att.transferName || safeName, mimeType: att.mimeType };
    }
  } catch (err) {
    logger.warn('imessage', 'Failed to copy attachment into media/inbound', { path: att.path, error: err.message });
  }
  return { path: att.path, kind, fileName: att.transferName || safeName, mimeType: att.mimeType };
}

export function createIMessageSender({ sendTextImpl = sendIMessageText, sendFileImpl = sendIMessageFile } = {}) {
  return async function sendIMessage({ target, sessionKey, text, filePath }) {
    if (filePath) {
      await sendFileImpl(target, filePath);
    }
    if (text && String(text).trim()) {
      await sendTextImpl(target, text);
    }
    recordOutboundMessage('imessage', target, text || `[media: ${path.basename(filePath || '')}]`, sessionKey);
  };
}

export function startIMessageAdapter({ router, signal, dbPath = getDefaultChatDbPath() }) {
  let running = true;
  const controller = new AbortController();
  const onAbort = () => {
    running = false;
    controller.abort();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const loop = (async () => {
    const recentInbound = new Map();
    const DEDUP_TTL_MS = 15_000;

    while (running && !controller.signal.aborted) {
      const cfg = loadConfig();
      const im = cfg.channels.imessage;
      const pollMs = Math.max(1000, Number(im.pollIntervalMs) || 2000);

      if (!im.enabled) {
        await sleep(5000, controller.signal);
        continue;
      }

      try {
        const state = loadState();
        if (state.imessage.last_rowid === null || state.imessage.last_rowid === undefined) {
          const maxRowId = getMaxRowId(dbPath);
          updateIMessageState({ last_rowid: maxRowId, last_poll_at: Date.now(), last_error: '' });
          logger.info('imessage', 'Initialized last_rowid to avoid replaying history', { last_rowid: maxRowId });
          await sleep(pollMs, controller.signal);
          continue;
        }

        const afterRowId = Number(state.imessage.last_rowid);
        const rows = fetchNewMessages(dbPath, afterRowId);
        let maxSeen = afterRowId;

        const now = Date.now();
        for (const [k, ts] of recentInbound.entries()) {
          if (now - ts > DEDUP_TTL_MS) recentInbound.delete(k);
        }

        for (const msg of rows) {
          if (msg.rowId > maxSeen) maxSeen = msg.rowId;
          let text = msg.text || '';
          const attachments = (msg.attachments || []).map(stageInboundAttachment);

          if (!text && attachments.length === 0) continue;

          const target = msg.chatGuid || msg.senderId;
          const senderId = msg.senderId || msg.chatIdentifier;

          // Check bot-sent echo guard for BOTH isFromMe=true AND isFromMe=false,
          // because Apple echoes self-chat messages back with is_from_me=0.
          if (isRecentlySentByBot(target, text) || isRecentlySentByBot(senderId, text)) {
            continue;
          }

          const prefix = String(im.selfPrefix || '@ag').trim();
          if (msg.isFromMe) {
            if (!im.allowSelfChat) continue;
            if (text.startsWith('/')) {
              // Allow slash commands in self-chat.
            } else if (prefix && text.toLowerCase().startsWith(prefix.toLowerCase())) {
              text = text.slice(prefix.length).trim();
              if (!text && attachments.length === 0) continue;
            } else {
              continue;
            }
          } else if (im.allowSelfChat && prefix && text.toLowerCase().startsWith(prefix.toLowerCase())) {
            text = text.slice(prefix.length).trim();
            if (!text && attachments.length === 0) continue;
          }

          const dedupKey = `${target}|${text.trim()}`;
          if (text.trim()) {
            const seenAt = recentInbound.get(dedupKey);
            if (seenAt && Date.now() - seenAt <= DEDUP_TTL_MS) {
              continue; // Skip duplicate self-chat echo row.
            }
            recentInbound.set(dedupKey, Date.now());
          }

          await router.handleInboundMessage({
            channel: 'imessage',
            senderId,
            target,
            sessionKey: `imessage:${target}`,
            text,
            attachments,
            rawId: msg.guid || String(msg.rowId),
          });
        }

        updateIMessageState({
          last_rowid: maxSeen,
          last_poll_at: Date.now(),
          last_error: '',
        });
      } catch (err) {
        if (controller.signal.aborted) break;
        logger.warn('imessage', 'Polling error', { error: err.message });
        updateIMessageState({ last_error: err.message, last_poll_at: Date.now() });
        await sleep(Math.max(pollMs, 5000), controller.signal);
        continue;
      }

      await sleep(pollMs, controller.signal);
    }
  })();

  return {
    stop: () => {
      running = false;
      controller.abort();
      signal?.removeEventListener('abort', onAbort);
    },
    done: loop,
  };
}
