import { ensureDataDir, loadConfig } from '../core/config.mjs';
import { logger } from '../core/logger.mjs';
import { createRouter } from '../core/router.mjs';
import { createIMessageSender, startIMessageAdapter } from '../channels/imessage/adapter.mjs';
import { createWechatSender, startWechatAdapter } from '../channels/wechat/adapter.mjs';

async function main() {
  ensureDataDir();
  const cfg = loadConfig();
  logger.info('daemon', 'Starting IM Bridge daemon', {
    wechatEnabled: cfg.channels.wechat.enabled,
    imessageEnabled: cfg.channels.imessage.enabled,
    defaultModel: process.env.IM_BRIDGE_DEFAULT_MODEL || cfg.defaultModel,
    defaultWorkspace: process.env.IM_BRIDGE_DEFAULT_WORKSPACE || cfg.defaultWorkspace || '(none)',
  });

  const controller = new AbortController();
  const shutdown = (sig) => {
    logger.info('daemon', `Received ${sig}, shutting down`);
    controller.abort();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  const wechatSender = createWechatSender();
  const imessageSender = createIMessageSender();
  const router = createRouter({
    senders: {
      wechat: wechatSender,
      imessage: imessageSender,
    },
  });

  const wx = startWechatAdapter({ router, signal: controller.signal });
  const im = startIMessageAdapter({ router, signal: controller.signal });

  await Promise.allSettled([wx.done, im.done]);
  logger.info('daemon', 'IM Bridge daemon stopped cleanly');
}

main().catch((err) => {
  logger.error('daemon', 'Fatal daemon error', { error: err?.stack || err?.message || String(err) });
  process.exit(1);
});
