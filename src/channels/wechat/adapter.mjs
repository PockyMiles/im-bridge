import path from 'node:path';
import { getMediaDir, loadConfig } from '../../core/config.mjs';
import { logger } from '../../core/logger.mjs';
import { buildConnectMenu } from '../../core/menu.mjs';
import {
  findLatestSessionForTarget,
  listSessions,
  loadState,
  recordOutboundMessage,
  updateWechatState,
} from '../../core/state.mjs';
import {
  DEFAULT_WECHAT_BASE_URL,
  WechatApiError,
  downloadMedia,
  getUpdates,
  sendTextMessage,
  uploadAndSendMedia,
} from './client.mjs';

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

function sanitizeFileName(name, fallback) {
  const base = path.basename(String(name || fallback)).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
  return base || fallback;
}

export async function parseWechatItems(msg, { fetchImpl = fetch } = {}) {
  const items = Array.isArray(msg?.item_list) ? msg.item_list : [];
  const textParts = [];
  const attachments = [];
  const mediaDir = getMediaDir('inbound');

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item !== 'object') continue;

    if (item.type === 1 && item.text_item?.text) {
      textParts.push(item.text_item.text);
    } else if (item.type === 2 && item.image_item?.media?.encrypt_query_param) {
      const fileName = `wx_img_${Date.now()}_${i}.jpg`;
      const destPath = path.join(mediaDir, fileName);
      try {
        await downloadMedia({
          encryptQueryParam: item.image_item.media.encrypt_query_param,
          aesKeyB64: item.image_item.media.aes_key,
          destPath,
          fetchImpl,
        });
        attachments.push({ path: destPath, kind: 'image', fileName, mimeType: 'image/jpeg' });
      } catch (err) {
        logger.warn('wechat', 'Failed to download inbound image', { error: err.message });
        textParts.push('[图片下载失败]');
      }
    } else if (item.type === 3) {
      if (item.voice_item?.text) {
        textParts.push(`[语音转文字] ${item.voice_item.text}`);
      } else {
        textParts.push('[收到一条语音消息]');
      }
    } else if (item.type === 4 && item.file_item?.media?.encrypt_query_param) {
      const safeName = sanitizeFileName(item.file_item.file_name, `wx_file_${Date.now()}_${i}`);
      const destPath = path.join(mediaDir, `${Date.now()}_${safeName}`);
      try {
        await downloadMedia({
          encryptQueryParam: item.file_item.media.encrypt_query_param,
          aesKeyB64: item.file_item.media.aes_key,
          destPath,
          fetchImpl,
        });
        attachments.push({ path: destPath, kind: 'file', fileName: item.file_item.file_name || safeName });
      } catch (err) {
        logger.warn('wechat', 'Failed to download inbound file', { error: err.message });
        textParts.push(`[文件下载失败: ${safeName}]`);
      }
    } else if (item.type === 5) {
      textParts.push('[收到一条视频消息]');
    }
  }

  return { text: textParts.join('\n').trim(), attachments };
}

export function createWechatSender({ fetchImpl = fetch } = {}) {
  return async function sendWechat({ target, sessionKey, text, filePath, contextToken }) {
    const cfg = loadConfig();
    const wx = cfg.channels.wechat;
    const baseUrl = wx.baseUrl || DEFAULT_WECHAT_BASE_URL;
    const botToken = wx.botToken;

    if (filePath) {
      await uploadAndSendMedia({
        baseUrl,
        botToken,
        toUserId: target,
        contextToken,
        filePath,
        fetchImpl,
      });
    }
    if (text && String(text).trim()) {
      await sendTextMessage({
        baseUrl,
        botToken,
        toUserId: target,
        contextToken,
        text,
        fetchImpl,
      });
    }
    recordOutboundMessage(target, text || `[media: ${path.basename(filePath || '')}]`, sessionKey);
  };
}

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export async function trySendConnectMenu({
  config = loadConfig(),
  sendWechat = createWechatSender(),
  menuCooldownMs = 60_000,
} = {}) {
  const wxCfg = config?.channels?.wechat || {};
  if (wxCfg.sendMenuOnConnect === false) {
    return { sent: false, reason: 'disabled' };
  }

  const state = loadState();
  const now = Date.now();
  if (menuCooldownMs > 0 && now - (state.wechat?.last_menu_sent_at || 0) < menuCooldownMs) {
    return { sent: false, reason: 'cooldown' };
  }

  let session = wxCfg.ownerUserId ? findLatestSessionForTarget(wxCfg.ownerUserId) : null;
  if (!session) {
    const sessions = listSessions();
    session = sessions[0] || null;
  }

  const hasActiveWindow = Boolean(
    session?.target
    && session?.contextToken
    && session?.lastInboundAt
    && now - session.lastInboundAt < TWENTY_FOUR_HOURS_MS,
  );

  if (!hasActiveWindow) {
    updateWechatState({ pending_welcome_menu: true });
    logger.info('wechat', 'No active 24h window yet; deferred connect menu to next inbound message');
    return { sent: false, reason: 'no_active_window', deferred: true };
  }

  const menuText = buildConnectMenu({ config, session, connected: true });
  try {
    await sendWechat({
      target: session.target,
      sessionKey: session.sessionKey,
      text: menuText,
      contextToken: session.contextToken,
    });
    updateWechatState({ pending_welcome_menu: false, last_menu_sent_at: Date.now() });
    logger.info('wechat', 'Sent connect welcome menu', { target: session.target });
    return { sent: true, target: session.target };
  } catch (err) {
    if (err instanceof WechatApiError && err.errcode === -2) {
      updateWechatState({ pending_welcome_menu: true });
      logger.warn('wechat', '24h window expired (-2); deferred connect menu to next inbound message');
      return { sent: false, reason: 'window_expired', deferred: true };
    }
    logger.warn('wechat', 'Failed to send connect menu', { error: err?.message || String(err) });
    return { sent: false, reason: 'error', error: err?.message || String(err) };
  }
}

export function startWechatAdapter({
  router,
  signal,
  fetchImpl = fetch,
  sendWechat = createWechatSender({ fetchImpl }),
  menuCooldownMs = 60_000,
}) {
  let running = true;
  const controller = new AbortController();
  const onAbort = () => {
    running = false;
    controller.abort();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const loop = (async () => {
    let backoffMs = 2000;
    let lastKnownToken = '';
    let wasConnected = false;

    while (running && !controller.signal.aborted) {
      const cfg = loadConfig();
      const wx = cfg.channels.wechat;

      if (!wx.enabled || !wx.botToken) {
        wasConnected = false;
        if (!wx.botToken) updateWechatState({ auth_status: 'unconfigured' });
        await sleep(10_000, controller.signal);
        continue;
      }

      const tokenChanged = wx.botToken !== lastKnownToken;
      if (tokenChanged || !wasConnected) {
        lastKnownToken = wx.botToken;
        wasConnected = true;
        backoffMs = 2000;
        updateWechatState({ auth_status: 'ok', last_error: '' });
        try {
          await trySendConnectMenu({ config: cfg, sendWechat, menuCooldownMs });
        } catch (err) {
          logger.warn('wechat', 'Connect menu hook error', { error: err?.message || String(err) });
        }
      }

      const state = loadState();
      const cursor = state.wechat.get_updates_buf || '';

      try {
        const resp = await getUpdates({
          baseUrl: wx.baseUrl || DEFAULT_WECHAT_BASE_URL,
          botToken: wx.botToken,
          cursor,
          timeoutMs: 45_000,
          signal: controller.signal,
          fetchImpl,
        });

        backoffMs = 2000;
        const msgs = Array.isArray(resp.msgs) ? resp.msgs : [];
        for (const msg of msgs) {
          if (msg.message_type !== 1) continue; // Only handle user inbound messages.
          const senderId = msg.from_user_id || '';
          if (!senderId) continue;

          const { text, attachments } = await parseWechatItems(msg, { fetchImpl });
          if (!text && attachments.length === 0) continue;

          await router.handleInboundMessage({
            channel: 'wechat',
            senderId,
            target: senderId,
            sessionKey: `wechat:${senderId}`,
            text,
            attachments,
            contextToken: msg.context_token || '',
            rawId: msg.message_id ? String(msg.message_id) : (msg.client_id || ''),
          });
        }

        updateWechatState({
          get_updates_buf: resp.get_updates_buf || cursor,
          auth_status: 'ok',
          last_poll_at: Date.now(),
          last_error: '',
        });
      } catch (err) {
        if (controller.signal.aborted) break;
        if (err?.name === 'AbortError' || String(err?.message || '').includes('getupdates timeout')) {
          continue; // Normal long-poll timeout.
        }
        if (err instanceof WechatApiError && err.errcode === -14) {
          wasConnected = false;
          logger.error('wechat', 'Bot token expired (-14). Re-login required via login-wechat.', { error: err.message });
          updateWechatState({ auth_status: 'expired', last_error: err.message, last_poll_at: Date.now() });
          await sleep(60_000, controller.signal);
          continue;
        }
        logger.warn('wechat', 'Polling error, backing off', { error: err.message, backoffMs });
        updateWechatState({ last_error: err.message, last_poll_at: Date.now() });
        await sleep(backoffMs, controller.signal);
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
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
