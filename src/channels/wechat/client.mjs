import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  decryptAesEcb,
  encodeOutboundAesKey,
  encryptAesEcb,
  generateAesKeyHex,
  generateFileKeyHex,
  generateWechatUin,
  md5Hex,
  parseInboundAesKey,
} from './crypto.mjs';

export const DEFAULT_WECHAT_BASE_URL = 'https://ilinkai.weixin.qq.com';
export const DEFAULT_WECHAT_CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c';
export const BASE_INFO = {
  channel_version: '3.0.0/antigravity-im-bridge-1.0.0',
  bot_agent: 'AntigravityIMBridge/1.0.0',
};

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);

export class WechatApiError extends Error {
  constructor(message, { errcode, errmsg, status } = {}) {
    super(message);
    this.name = 'WechatApiError';
    this.errcode = errcode;
    this.errmsg = errmsg;
    this.status = status;
  }
}

export function buildWechatHeaders(botToken = '') {
  const headers = {
    'Content-Type': 'application/json',
    'X-WECHAT-UIN': generateWechatUin(),
  };
  if (botToken) {
    headers.AuthorizationType = 'ilink_bot_token';
    headers.Authorization = `Bearer ${botToken}`;
  }
  return headers;
}

function normalizeBaseUrl(baseUrl) {
  const raw = String(baseUrl || DEFAULT_WECHAT_BASE_URL).trim();
  return raw.replace(/\/+$/, '');
}

function assertOkResponse(data, endpoint) {
  if (!data || typeof data !== 'object') return data;
  const errcode = data.errcode ?? data.ret ?? 0;
  if (errcode !== 0) {
    if (errcode === -14) {
      throw new WechatApiError(
        `WeChat iLink session/token expired (errcode -14) on ${endpoint}. Please run login-wechat again.`,
        { errcode, errmsg: data.errmsg || '' },
      );
    }
    if (errcode === -2) {
      throw new WechatApiError(
        `WeChat 24-hour messaging window expired or context invalid (errcode -2) on ${endpoint}. Ask the user to send a message to the bot first.`,
        { errcode, errmsg: data.errmsg || '' },
      );
    }
    throw new WechatApiError(
      `WeChat iLink error on ${endpoint}: errcode=${errcode} ${data.errmsg || ''}`.trim(),
      { errcode, errmsg: data.errmsg || '' },
    );
  }
  return data;
}

export function splitTextChunks(text, maxLen = 3500) {
  const input = String(text ?? '');
  if (!input) return [];
  if (input.length <= maxLen) return [input];

  const chunks = [];
  let remaining = input;
  while (remaining.length > maxLen) {
    const window = remaining.slice(0, maxLen);
    let splitAt = window.lastIndexOf('\n\n');
    if (splitAt < maxLen * 0.4) splitAt = window.lastIndexOf('\n');
    if (splitAt < maxLen * 0.4) splitAt = window.lastIndexOf(' ');
    if (splitAt < maxLen * 0.2) splitAt = maxLen;
    chunks.push(remaining.slice(0, splitAt).trimEnd());
    remaining = remaining.slice(splitAt).replace(/^\s+/, '');
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export async function getBotQrCode(baseUrl = DEFAULT_WECHAT_BASE_URL, { fetchImpl = fetch } = {}) {
  const url = `${normalizeBaseUrl(baseUrl)}/ilink/bot/get_bot_qrcode?bot_type=3`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { 'X-WECHAT-UIN': generateWechatUin() },
  });
  if (!res.ok) {
    throw new WechatApiError(`Failed to request WeChat QR code: HTTP ${res.status}`, { status: res.status });
  }
  const data = await res.json();
  return assertOkResponse(data, 'get_bot_qrcode');
}

export async function getQrCodeStatus(baseUrl = DEFAULT_WECHAT_BASE_URL, qrcode, { fetchImpl = fetch } = {}) {
  const url = `${normalizeBaseUrl(baseUrl)}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { 'X-WECHAT-UIN': generateWechatUin() },
  });
  if (!res.ok) {
    throw new WechatApiError(`Failed to poll WeChat QR status: HTTP ${res.status}`, { status: res.status });
  }
  const data = await res.json();
  return data;
}

export async function getUpdates({
  baseUrl = DEFAULT_WECHAT_BASE_URL,
  botToken,
  cursor = '',
  timeoutMs = 45_000,
  signal,
  fetchImpl = fetch,
}) {
  const url = `${normalizeBaseUrl(baseUrl)}/ilink/bot/getupdates`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('getupdates timeout')), timeoutMs);
  const onOuterAbort = () => controller.abort(signal.reason);
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeout);
      throw signal.reason || new Error('aborted');
    }
    signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: buildWechatHeaders(botToken),
      body: JSON.stringify({
        get_updates_buf: cursor || '',
        base_info: BASE_INFO,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new WechatApiError(`getupdates HTTP ${res.status}`, { status: res.status });
    }
    const data = await res.json();
    return assertOkResponse(data, 'getupdates');
  } finally {
    clearTimeout(timeout);
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }
}

export async function sendMessagePayload({
  baseUrl = DEFAULT_WECHAT_BASE_URL,
  botToken,
  toUserId,
  contextToken,
  itemList,
  fetchImpl = fetch,
}) {
  if (!botToken) throw new WechatApiError('WeChat botToken is not configured');
  if (!toUserId) throw new WechatApiError('Missing toUserId for WeChat sendmessage');
  if (!contextToken) {
    throw new WechatApiError(
      'Missing context_token for WeChat sendmessage. Send a message to the bot from WeChat first to open a session.',
      { errcode: -2 },
    );
  }

  const url = `${normalizeBaseUrl(baseUrl)}/ilink/bot/sendmessage`;
  const body = {
    msg: {
      from_user_id: '',
      to_user_id: toUserId,
      client_id: crypto.randomUUID(),
      message_type: 2,
      message_state: 2,
      context_token: contextToken,
      item_list: itemList,
    },
    base_info: BASE_INFO,
  };

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: buildWechatHeaders(botToken),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new WechatApiError(`sendmessage HTTP ${res.status}`, { status: res.status });
  }
  const data = await res.json().catch(() => ({}));
  return assertOkResponse(data, 'sendmessage');
}

export async function sendTextMessage({
  baseUrl = DEFAULT_WECHAT_BASE_URL,
  botToken,
  toUserId,
  contextToken,
  text,
  fetchImpl = fetch,
}) {
  const chunks = splitTextChunks(text, 3500);
  if (chunks.length === 0) return [];
  const results = [];
  for (const chunk of chunks) {
    const res = await sendMessagePayload({
      baseUrl,
      botToken,
      toUserId,
      contextToken,
      itemList: [{ type: 1, text_item: { text: chunk } }],
      fetchImpl,
    });
    results.push(res);
  }
  return results;
}

export async function uploadAndSendMedia({
  baseUrl = DEFAULT_WECHAT_BASE_URL,
  cdnBase = DEFAULT_WECHAT_CDN_BASE,
  botToken,
  toUserId,
  contextToken,
  filePath,
  fetchImpl = fetch,
}) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }
  const ext = path.extname(filePath).toLowerCase();
  const isImage = IMAGE_EXTENSIONS.has(ext);
  const mediaType = isImage ? 1 : 3;

  const plaintext = fs.readFileSync(filePath);
  const rawsize = plaintext.length;
  const rawfilemd5 = md5Hex(plaintext);
  const aeskey = generateAesKeyHex();
  const filekey = generateFileKeyHex();
  const ciphertext = encryptAesEcb(plaintext, aeskey);
  const filesize = ciphertext.length;

  // Step 1: Request upload URL / params.
  const uploadUrlEndpoint = `${normalizeBaseUrl(baseUrl)}/ilink/bot/getuploadurl`;
  const urlRes = await fetchImpl(uploadUrlEndpoint, {
    method: 'POST',
    headers: buildWechatHeaders(botToken),
    body: JSON.stringify({
      filekey,
      media_type: mediaType,
      to_user_id: toUserId,
      rawsize,
      filesize,
      rawfilemd5,
      no_need_thumb: true,
      aeskey,
      base_info: BASE_INFO,
    }),
  });
  if (!urlRes.ok) {
    throw new WechatApiError(`getuploadurl HTTP ${urlRes.status}`, { status: urlRes.status });
  }
  const urlData = assertOkResponse(await urlRes.json(), 'getuploadurl');

  const uploadTarget = urlData.upload_full_url
    || (urlData.upload_param
      ? `${cdnBase.replace(/\/+$/, '')}/upload?encrypted_query_param=${encodeURIComponent(urlData.upload_param)}&filekey=${encodeURIComponent(filekey)}`
      : '');
  if (!uploadTarget) {
    throw new WechatApiError('getuploadurl response missing upload_full_url and upload_param');
  }

  // Step 2: Upload AES-128-ECB encrypted bytes to CDN.
  const cdnRes = await fetchImpl(uploadTarget, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: ciphertext,
  });
  if (!cdnRes.ok) {
    throw new WechatApiError(`WeChat CDN upload HTTP ${cdnRes.status}`, { status: cdnRes.status });
  }

  const encryptQueryParam = cdnRes.headers.get('x-encrypted-param') || urlData.encrypt_query_param || '';
  if (!encryptQueryParam) {
    throw new WechatApiError('WeChat CDN upload response missing x-encrypted-param header');
  }

  // Step 3: Send message referencing encrypted CDN media.
  const encodedAesKey = encodeOutboundAesKey(aeskey);
  const item = isImage
    ? {
        type: 2,
        image_item: {
          media: {
            encrypt_query_param: encryptQueryParam,
            aes_key: encodedAesKey,
          },
          mid_size: filesize,
        },
      }
    : {
        type: 4,
        file_item: {
          media: {
            encrypt_query_param: encryptQueryParam,
            aes_key: encodedAesKey,
          },
          file_name: path.basename(filePath),
          len: String(rawsize),
        },
      };

  const sendRes = await sendMessagePayload({
    baseUrl,
    botToken,
    toUserId,
    contextToken,
    itemList: [item],
    fetchImpl,
  });

  return { kind: isImage ? 'image' : 'file', fileName: path.basename(filePath), sendRes };
}

export async function downloadMedia({
  cdnBase = DEFAULT_WECHAT_CDN_BASE,
  encryptQueryParam,
  aesKeyB64,
  destPath,
  fetchImpl = fetch,
}) {
  if (!encryptQueryParam) throw new Error('Missing encrypt_query_param for WeChat media download');
  const url = `${cdnBase.replace(/\/+$/, '')}/download?encrypted_query_param=${encodeURIComponent(encryptQueryParam)}`;
  const res = await fetchImpl(url, { method: 'GET' });
  if (!res.ok) {
    throw new WechatApiError(`WeChat CDN download HTTP ${res.status}`, { status: res.status });
  }
  const ciphertext = Buffer.from(await res.arrayBuffer());
  const keyBuf = parseInboundAesKey(aesKeyB64);
  const plaintext = decryptAesEcb(ciphertext, keyBuf);
  fs.mkdirSync(path.dirname(destPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(destPath, plaintext, { mode: 0o600 });
  return destPath;
}
