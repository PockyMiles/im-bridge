import fs from 'node:fs';
import path from 'node:path';
import { resolveGeminiApiKey } from '../core/config.mjs';

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

const INLINE_BINARY_LIMIT_BYTES = 15 * 1024 * 1024;
const INLINE_TEXT_LIMIT_BYTES = 200 * 1024;

const MODEL_ALIASES = {
  flash: 'gemini-2.5-flash',
  pro: 'gemini-2.5-pro',
  flash_lite: 'gemini-2.5-flash-lite',
  'flash-lite': 'gemini-2.5-flash-lite',
};

const EXT_MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.ts': 'text/typescript',
  '.py': 'text/x-python',
  '.html': 'text/html',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
};

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.json', '.csv', '.js', '.mjs', '.ts', '.py', '.html', '.xml', '.yaml', '.yml',
]);

export class GeminiApiError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'GeminiApiError';
    this.status = status;
    this.code = code;
  }
}

export function resolveGeminiModel(requested, defaultModel = DEFAULT_GEMINI_MODEL) {
  const candidate = String(requested || defaultModel || DEFAULT_GEMINI_MODEL).trim();
  const alias = MODEL_ALIASES[candidate.toLowerCase()];
  return alias || candidate || DEFAULT_GEMINI_MODEL;
}

export function inferMimeType(filePath, explicitMime = '') {
  const cleanExplicit = String(explicitMime || '').trim().toLowerCase();
  if (cleanExplicit && cleanExplicit !== 'application/octet-stream') {
    return cleanExplicit;
  }
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return EXT_MIME_MAP[ext] || 'application/octet-stream';
}

function isTextAttachment(filePath, mimeType) {
  if (mimeType.startsWith('text/')) return true;
  if (mimeType === 'application/json' || mimeType === 'application/xml') return true;
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

async function uploadToGeminiFilesApi({ baseUrl, apiKey, filePath, mimeType, displayName, fetchImpl = fetch }) {
  const fileBytes = fs.readFileSync(filePath);
  const boundary = `----imbridge${Date.now()}${Math.random().toString(16).slice(2)}`;
  const metadata = JSON.stringify({ file: { display_name: displayName } });

  const header1 = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
    'utf8',
  );
  const header2 = Buffer.from(
    `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    'utf8',
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const body = Buffer.concat([header1, header2, fileBytes, footer]);

  const url = `${baseUrl.replace(/\/+$/, '')}/upload/v1beta/files`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'X-Goog-Upload-Protocol': 'multipart',
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new GeminiApiError(`Gemini Files API upload failed (HTTP ${res.status}): ${errText.slice(0, 200)}`, {
      status: res.status,
    });
  }

  const data = await res.json();
  const fileUri = data?.file?.uri || data?.uri || '';
  if (!fileUri) {
    throw new GeminiApiError('Gemini Files API upload response missing file URI');
  }
  return fileUri;
}

export async function buildAttachmentParts(attachments, { baseUrl = DEFAULT_GEMINI_BASE_URL, apiKey = '', fetchImpl = fetch } = {}) {
  const requestParts = [];
  const historyParts = [];

  for (const att of Array.isArray(attachments) ? attachments : []) {
    const filePath = att?.path;
    if (!filePath || !fs.existsSync(filePath)) {
      continue;
    }
    const displayName = att.fileName || path.basename(filePath);
    const mimeType = inferMimeType(filePath, att.mimeType);
    const stat = fs.statSync(filePath);

    if (isTextAttachment(filePath, mimeType) && stat.size <= INLINE_TEXT_LIMIT_BYTES) {
      const content = fs.readFileSync(filePath, 'utf8');
      requestParts.push({ text: `[File: ${displayName}]\n${content}` });
      historyParts.push({ text: `[Attachment: ${displayName}]` });
      continue;
    }

    if (stat.size <= INLINE_BINARY_LIMIT_BYTES) {
      const base64 = fs.readFileSync(filePath).toString('base64');
      requestParts.push({
        inline_data: {
          mime_type: mimeType,
          data: base64,
        },
      });
      historyParts.push({ text: `[Attachment: ${displayName} (${mimeType})]` });
    } else {
      const fileUri = await uploadToGeminiFilesApi({
        baseUrl,
        apiKey,
        filePath,
        mimeType,
        displayName,
        fetchImpl,
      });
      requestParts.push({
        file_data: {
          mime_type: mimeType,
          file_uri: fileUri,
        },
      });
      historyParts.push({ text: `[Attachment: ${displayName} (${mimeType})]` });
    }
  }

  return { requestParts, historyParts };
}

export function extractReplyAndSources(responseJson) {
  const candidate = responseJson?.candidates?.[0];
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const textParts = parts
    .filter((p) => p && !p.thought && typeof p.text === 'string' && p.text.length > 0)
    .map((p) => p.text);

  let rawText = textParts.join('').trim();
  if (!rawText) {
    const finishReason = candidate?.finishReason || responseJson?.promptFeedback?.blockReason || '';
    if (finishReason) {
      rawText = `（Gemini 未返回文本内容，原因：${finishReason}）`;
    }
  }

  const chunks = Array.isArray(candidate?.groundingMetadata?.groundingChunks)
    ? candidate.groundingMetadata.groundingChunks
    : [];
  const seen = new Set();
  const sources = [];
  for (const chunk of chunks) {
    const uri = chunk?.web?.uri;
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    const title = chunk?.web?.title || uri;
    sources.push({ title, uri });
    if (sources.length >= 3) break;
  }

  let replyText = rawText;
  if (sources.length > 0 && rawText) {
    const sourceLines = sources.map((s) => `- ${s.title}: ${s.uri}`);
    replyText = `${rawText}\n\n参考来源：\n${sourceLines.join('\n')}`;
  }

  return { replyText, rawText, sources };
}

function trimHistory(history, maxTurns = 20) {
  const maxEntries = Math.max(2, Number(maxTurns || 20) * 2);
  let trimmed = Array.isArray(history) ? history.slice(-maxEntries) : [];
  while (trimmed.length > 0 && trimmed[0]?.role !== 'user') {
    trimmed = trimmed.slice(1);
  }
  return trimmed;
}

function formatHttpError(status, bodyText) {
  let apiMsg = '';
  try {
    const parsed = JSON.parse(bodyText);
    apiMsg = parsed?.error?.message || '';
  } catch {
    apiMsg = String(bodyText || '').trim().slice(0, 200);
  }

  if (status === 401 || status === 403) {
    return new GeminiApiError(
      `Gemini API Key 无效或无权限 (HTTP ${status})${apiMsg ? `: ${apiMsg}` : ''}。请重新运行 set-gemini --api-key <KEY>。`,
      { status },
    );
  }
  if (status === 429) {
    return new GeminiApiError(
      `Gemini API 请求过于频繁或配额已用尽 (HTTP 429)${apiMsg ? `: ${apiMsg}` : ''}。`,
      { status },
    );
  }
  return new GeminiApiError(
    `Gemini API 请求失败 (HTTP ${status})${apiMsg ? `: ${apiMsg}` : ''}`,
    { status },
  );
}

export async function dispatchToGemini({ config, session, msg, fetchImpl = fetch }) {
  const apiKey = resolveGeminiApiKey(config);
  if (!apiKey) {
    throw new GeminiApiError(
      '尚未配置 Gemini API Key。请运行：im-bridge set-gemini --api-key <YOUR_KEY>（或设置环境变量 GEMINI_API_KEY）。',
    );
  }

  const gCfg = config?.backends?.gemini || {};
  const baseUrl = String(gCfg.baseUrl || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, '');
  const model = resolveGeminiModel(session?.geminiModel || session?.model, gCfg.model || DEFAULT_GEMINI_MODEL);
  const googleSearch = typeof session?.googleSearch === 'boolean'
    ? session.googleSearch
    : gCfg.googleSearch !== false;
  const maxHistoryTurns = gCfg.maxHistoryTurns || 20;

  const priorHistory = trimHistory(session?.geminiHistory || [], maxHistoryTurns);

  const userText = String(msg?.text ?? '').trim();
  const { requestParts: attRequestParts, historyParts: attHistoryParts } = await buildAttachmentParts(
    msg?.attachments || [],
    { baseUrl, apiKey, fetchImpl },
  );

  const currentRequestParts = [];
  const currentHistoryParts = [];
  if (userText) {
    currentRequestParts.push({ text: userText });
    currentHistoryParts.push({ text: userText });
  }
  currentRequestParts.push(...attRequestParts);
  currentHistoryParts.push(...attHistoryParts);

  if (currentRequestParts.length === 0) {
    return {
      replyText: '未检测到可处理的文本或附件内容。',
      model,
      nextHistory: priorHistory,
      usedSearch: googleSearch,
      sourcesCount: 0,
    };
  }

  const payload = {
    contents: [
      ...priorHistory,
      { role: 'user', parts: currentRequestParts },
    ],
  };

  if (typeof gCfg.systemInstruction === 'string' && gCfg.systemInstruction.trim()) {
    payload.system_instruction = {
      parts: [{ text: gCfg.systemInstruction.trim() }],
    };
  }
  if (googleSearch) {
    payload.tools = [{ google_search: {} }];
  }

  const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw formatHttpError(res.status, errText);
  }

  const data = await res.json();
  const { replyText, rawText, sources } = extractReplyAndSources(data);

  const updatedHistory = trimHistory([
    ...priorHistory,
    { role: 'user', parts: currentHistoryParts },
    { role: 'model', parts: [{ text: rawText || replyText }] },
  ], maxHistoryTurns);

  return {
    replyText: replyText || '（Gemini 未返回内容）',
    model,
    nextHistory: updatedHistory,
    usedSearch: googleSearch,
    sourcesCount: sources.length,
  };
}

export async function checkGeminiConnection({ config, fetchImpl = fetch }) {
  const apiKey = resolveGeminiApiKey(config);
  if (!apiKey) {
    return {
      ok: false,
      error: 'Gemini API Key is not configured. Run `set-gemini --api-key <KEY>` or set GEMINI_API_KEY.',
    };
  }

  const gCfg = config?.backends?.gemini || {};
  const model = resolveGeminiModel(gCfg.model, DEFAULT_GEMINI_MODEL);
  try {
    const res = await dispatchToGemini({
      config: {
        ...config,
        backends: {
          ...config.backends,
          gemini: {
            ...gCfg,
            googleSearch: false,
            systemInstruction: '',
          },
        },
      },
      session: { geminiHistory: [], googleSearch: false },
      msg: { text: 'Reply with OK', attachments: [] },
      fetchImpl,
    });
    return { ok: true, model: res.model, reply: res.replyText };
  } catch (err) {
    return { ok: false, model, error: err?.message || String(err) };
  }
}
