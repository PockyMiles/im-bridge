import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import { ensureDataDir, getDataDir, loadConfig, normalizeIdentifier, saveConfig } from '../../core/config.mjs';
import { logger } from '../../core/logger.mjs';
import { buildConnectMenu } from '../../core/menu.mjs';
import { updateWechatState } from '../../core/state.mjs';
import { DEFAULT_WECHAT_BASE_URL, getBotQrCode, getQrCodeStatus } from './client.mjs';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function loginWechat({
  baseUrl,
  timeoutMs = 5 * 60 * 1000,
  pollIntervalMs = 2000,
  onStatus = (line) => process.stdout.write(`${line}\n`),
  fetchImpl = fetch,
} = {}) {
  ensureDataDir();
  const cfg = loadConfig();
  const targetBaseUrl = baseUrl || cfg.channels.wechat.baseUrl || DEFAULT_WECHAT_BASE_URL;

  const qrResp = await getBotQrCode(targetBaseUrl, { fetchImpl });
  const qrcode = qrResp.qrcode;
  const content = qrResp.qrcode_img_content || qrcode;
  if (!qrcode) {
    throw new Error(`Unexpected get_bot_qrcode response: ${JSON.stringify(qrResp)}`);
  }

  const dataDir = getDataDir();
  const qrPngPath = path.join(dataDir, 'wechat-qr.png');
  const qrTxtPath = path.join(dataDir, 'wechat-qr.txt');

  let terminalQr = '';
  try {
    terminalQr = await QRCode.toString(content, { type: 'utf8', small: true });
    fs.writeFileSync(qrTxtPath, terminalQr, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Terminal QR rendering is best-effort.
  }

  try {
    await QRCode.toFile(qrPngPath, content, { type: 'png', width: 320, margin: 2 });
    fs.chmodSync(qrPngPath, 0o600);
  } catch (err) {
    logger.warn('wechat-login', 'Failed to write QR PNG', { error: err.message });
  }

  onStatus('请使用微信扫描下方二维码登录（或打开生成的二维码图片）:');
  onStatus(`二维码图片: ${qrPngPath}`);
  if (terminalQr) {
    onStatus(terminalQr);
  }

  const startedAt = Date.now();
  let lastStatus = '';

  while (Date.now() - startedAt < timeoutMs) {
    await sleep(pollIntervalMs);
    const statusResp = await getQrCodeStatus(targetBaseUrl, qrcode, { fetchImpl });
    const status = statusResp.status || 'unknown';

    if (status !== lastStatus) {
      lastStatus = status;
      if (status === 'wait') {
        onStatus('等待扫码...');
      } else if (status === 'scaned' || status === 'scanned') {
        onStatus('已扫码，请在手机微信上确认登录...');
      } else if (status === 'confirmed') {
        const latestCfg = loadConfig();
        const botToken = statusResp.bot_token || '';
        const botId = statusResp.ilink_bot_id || '';
        const ownerUserId = statusResp.ilink_user_id || '';
        const resolvedBaseUrl = statusResp.baseurl || targetBaseUrl;

        latestCfg.channels.wechat.enabled = true;
        latestCfg.channels.wechat.baseUrl = resolvedBaseUrl;
        latestCfg.channels.wechat.botToken = botToken;
        latestCfg.channels.wechat.botId = botId;
        latestCfg.channels.wechat.ownerUserId = ownerUserId;

        if (ownerUserId) {
          const normOwner = normalizeIdentifier('wechat', ownerUserId);
          const exists = latestCfg.channels.wechat.allowlist.some(
            (e) => normalizeIdentifier('wechat', e) === normOwner,
          );
          if (!exists) {
            latestCfg.channels.wechat.allowlist.push(normOwner);
          }
        }
        saveConfig(latestCfg);
        updateWechatState({ auth_status: 'ok', last_error: '', pending_welcome_menu: true });

        onStatus(`微信登录成功！bot_id=${botId || '(none)'}, owner=${ownerUserId || '(none)'}`);
        onStatus(`已自动启用微信渠道并将你的账号加入白名单。`);
        onStatus('');
        onStatus(buildConnectMenu({ config: latestCfg, connected: true }));
        return {
          ok: true,
          botId,
          ownerUserId,
          baseUrl: resolvedBaseUrl,
          qrPngPath,
        };
      } else if (status === 'expired') {
        throw new Error('WeChat login QR code expired. Please run login-wechat again.');
      }
    }
  }

  throw new Error('WeChat login timed out waiting for confirmation.');
}
