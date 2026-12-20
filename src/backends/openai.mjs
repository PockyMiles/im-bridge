import fs from 'node:fs';
import path from 'node:path';
import {
  isLocalBaseUrl,
  isOpenAiConfigured,
  normalizeOpenAiBaseUrl,
  resolveOpenAiApiKey,
} from '../core/config.mjs';

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

const INLINE_BINARY_LIMIT_BYTES = 15 * 1024 * 1024;
const INLINE_TEXT_LIMIT_BYTES = 200 * 1024;

const EXT_MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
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

export class OpenAiApiError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'OpenAiApiError';
    this.status = status;
    this.code = code;
  }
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

function isOfficialOpenAiHost(baseUrl) {
  try {
    return new URL(normalizeOpenAiBaseUrl(baseUrl)).hostname.toLowerCase() === 'api.openai.com';
  } catch {
    return false;
  }
}

export function selectApiMode({ apiMode = 'auto', baseUrl = DEFAULT_OPENAI_BASE_URL, webSearch = false }) {
  const mode = String(apiMode || 'auto').trim().toLowerCase();
  if (mode === 'responses') return 'responses';
  if (mode === 'chat') return 'chat';
  return webSearch && isOfficialOpenAiHost(baseUrl) ? 'responses' : 'chat';
}

function buildAttachmentParts(attachments, mode) {
  const requestParts = [];
  const historyTexts = [];

  for (const att of Array.isArray(attachments) ? attachments : []) {
    const filePath = att?.path;
    if (!filePath || !fs.existsSync(filePath)) continue;

    const displayName = att.fileName || path.basename(filePath);
    const mimeType = inferMimeType(filePath, att.mimeType);
    const stat = fs.statSync(filePath);

    if (isTextAttachment(filePath, mimeType) && stat.size <= INLINE_TEXT_LIMIT_BYTES) {
      const content = fs.readFileSync(filePath, 'utf8');
      requestParts.push(
        mode === 'responses'
          ? { type: 'input_text', text: `[File: ${displayName}]\n${content}` }
          : { type: 'text', text: `[File: ${displayName}]\n${content}` },
      );
      historyTexts.push(`[Attachment: ${displayName}]`);
      continue;
    }

    if (mimeType.startsWith('image/') && stat.size <= INLINE_BINARY_LIMIT_BYTES) {
      const base64 = fs.readFileSync(filePath).toString('base64');
      const dataUrl = `data:${mimeType};base64,${base64}`;
      requestParts.push(
        mode === 'responses'
          ? { type: 'input_image', image_url: dataUrl }
          : { type: 'image_url', image_url: { url: dataUrl } },
      );
      historyTexts.push(`[Attachment: ${displayName} (${mimeType})]`);
      continue;
    }

    if (mimeType === 'application/pdf' && stat.size <= INLINE_BINARY_LIMIT_BYTES) {
      const base64 = fs.readFileSync(filePath).toString('base64');
      const dataUrl = `data:${mimeType};base64,${base64}`;
      requestParts.push(
        mode === 'responses'
          ? { type: 'input_file', filename: displayName, file_data: dataUrl }
          : { type: 'file', file: { filename: displayName, file_data: dataUrl } },
      );
      historyTexts.push(`[Attachment: ${displayName} (application/pdf)]`);
      continue;
    }

    // Unsupported or oversized attachment: notify model with lightweight text placeholder.
    const note = `[Attachment omitted: ${displayName} (${mimeType}, ${stat.size} bytes)]`;
    requestParts.push(mode === 'responses' ? { type: 'input_text', text: note } : { type: 'text', text: note });
    historyTexts.push(note);
  }

  return { requestParts, historyTexts };
}

function appendUniqueSources(rawText, annotations) {
  const seen = new Set();
  const sources = [];
  for (const ann of Array.isArray(annotations) ? annotations : []) {
    const url = ann?.url || ann?.url_citation?.url || '';
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = ann?.title || ann?.url_citation?.title || url;
    sources.push({ title, url });
    if (sources.length >= 3) break;
  }

  if (sources.length > 0 && rawText) {
    const lines = sources.map((s) => `- ${s.title}: ${s.url}`);
    return { replyText: `${rawText}\n\n参考来源：\n${lines.join('\n')}`, sources };
  }
  return { replyText: rawText, sources };
}

export function extractChatCompletionReply(data) {
  const message = data?.choices?.[0]?.message;
  let rawText = '';
  if (typeof message?.content === 'string') {
    rawText = message.content.trim();
  } else if (Array.isArray(message?.content)) {
    rawText = message.content
      .filter((p) => p && typeof p.text === 'string')
      .map((p) => p.text)
      .join('')
      .trim();
  }

  const annotations = Array.isArray(message?.annotations) ? message.annotations : [];
  const { replyText, sources } = appendUniqueSources(rawText, annotations);
  return { replyText, rawText, sources };
}

export function extractResponsesReply(data) {
  const textParts = [];
  const annotations = [];

  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    textParts.push(data.output_text.trim());
  }

  for (const item of Array.isArray(data?.output) ? data.output : []) {
    if (item?.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part?.type === 'output_text') {
        if (textParts.length === 0 && typeof part.text === 'string' && part.text) {
          textParts.push(part.text);
        }
        if (Array.isArray(part.annotations)) {
          annotations.push(...part.annotations);
        }
      }
    }
  }

  const rawText = textParts.join('').trim();
  const { replyText, sources } = appendUniqueSources(rawText, annotations);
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

function formatHttpError(status, bodyText, endpoint) {
  let apiMsg = '';
  let apiCode = '';
  try {
    const parsed = JSON.parse(bodyText);
    apiMsg = parsed?.error?.message || parsed?.message || '';
    apiCode = parsed?.error?.code || '';
  } catch {
    apiMsg = String(bodyText || '').trim().slice(0, 200);
  }

  if (status === 401 || status === 403) {
    return new OpenAiApiError(
      `OpenAI API Key 无效或无权限 (HTTP ${status})${apiMsg ? `: ${apiMsg}` : ''}。请重新运行 set-openai --api-key <KEY>。`,
      { status, code: apiCode },
    );
  }
  if (status === 429) {
    return new OpenAiApiError(
      `OpenAI API 请求过于频繁或配额已用尽 (HTTP 429)${apiMsg ? `: ${apiMsg}` : ''}。`,
      { status, code: apiCode },
    );
  }
  return new OpenAiApiError(
    `OpenAI API 请求失败 (${endpoint}, HTTP ${status})${apiMsg ? `: ${apiMsg}` : ''}`,
    { status, code: apiCode },
  );
}

function buildAuthHeaders(apiKey) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function callResponsesApi({ baseUrl, apiKey, model, systemInstruction, priorHistory, userText, attachments, webSearch, fetchImpl }) {
  const { requestParts, historyTexts } = buildAttachmentParts(attachments, 'responses');
  const currentParts = [];
  const historySummary = [];

  if (userText) {
    currentParts.push({ type: 'input_text', text: userText });
    historySummary.push(userText);
  }
  currentParts.push(...requestParts);
  historySummary.push(...historyTexts);

  if (currentParts.length === 0) {
    return { empty: true };
  }

  const input = [
    ...priorHistory.map((turn) => ({
      role: turn.role,
      content: [
        {
          type: turn.role === 'assistant' ? 'output_text' : 'input_text',
          text: String(turn.content ?? ''),
        },
      ],
    })),
    {
      role: 'user',
      content: currentParts,
    },
  ];

  const payload = { model, input };
  if (systemInstruction) {
    payload.instructions = systemInstruction;
  }
  if (webSearch) {
    payload.tools = [{ type: 'web_search' }];
  }

  const url = `${baseUrl}/responses`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: buildAuthHeaders(apiKey),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw formatHttpError(res.status, errText, '/responses');
  }
  const data = await res.json();
  const { replyText, rawText, sources } = extractResponsesReply(data);
  return {
    empty: false,
    replyText: replyText || '（OpenAI 未返回内容）',
    rawText: rawText || replyText,
    sources,
    userHistoryText: historySummary.join('\n'),
    apiUsed: 'responses',
    usedSearch: Boolean(webSearch),
  };
}

async function callChatCompletionsApi({ baseUrl, apiKey, model, systemInstruction, priorHistory, userText, attachments, fetchImpl }) {
  const { requestParts, historyTexts } = buildAttachmentParts(attachments, 'chat');
  const currentParts = [];
  const historySummary = [];

  if (userText) {
    currentParts.push({ type: 'text', text: userText });
    historySummary.push(userText);
  }
  currentParts.push(...requestParts);
  historySummary.push(...historyTexts);

  if (currentParts.length === 0) {
    return { empty: true };
  }

  const messages = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }
  for (const turn of priorHistory) {
    messages.push({ role: turn.role, content: String(turn.content ?? '') });
  }
  // Use plain string when text-only for widest compatibility with OpenAI-compatible providers.
  if (currentParts.length === 1 && currentParts[0].type === 'text') {
    messages.push({ role: 'user', content: currentParts[0].text });
  } else {
    messages.push({ role: 'user', content: currentParts });
  }

  const url = `${baseUrl}/chat/completions`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: buildAuthHeaders(apiKey),
    body: JSON.stringify({ model, messages }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw formatHttpError(res.status, errText, '/chat/completions');
  }
  const data = await res.json();
  const { replyText, rawText, sources } = extractChatCompletionReply(data);
  return {
    empty: false,
    replyText: replyText || '（OpenAI 未返回内容）',
    rawText: rawText || replyText,
    sources,
    userHistoryText: historySummary.join('\n'),
    apiUsed: 'chat',
    usedSearch: false,
  };
}

export async function dispatchToOpenAi({ config, session, msg, fetchImpl = fetch }) {
  const oCfg = config?.backends?.openai || {};
  const baseUrl = normalizeOpenAiBaseUrl(oCfg.baseUrl || DEFAULT_OPENAI_BASE_URL);
  const apiKey = resolveOpenAiApiKey(config);

  if (!isOpenAiConfigured(config)) {
    throw new OpenAiApiError(
      '尚未配置 OpenAI API Key。请运行：im-bridge set-openai --api-key <YOUR_KEY>（或设置环境变量 OPENAI_API_KEY，本地 Ollama 等免密服务可将 --base-url 设为 http://localhost:11434/v1）。',
    );
  }

  const model = String(session?.openaiModel || oCfg.model || DEFAULT_OPENAI_MODEL).trim();
  const apiMode = String(oCfg.apiMode || 'auto').trim().toLowerCase();
  const webSearch = typeof session?.webSearch === 'boolean' ? session.webSearch : Boolean(oCfg.webSearch);
  const systemInstruction = typeof oCfg.systemInstruction === 'string' ? oCfg.systemInstruction.trim() : '';
  const maxHistoryTurns = oCfg.maxHistoryTurns || 20;
  const priorHistory = trimHistory(session?.openaiHistory || [], maxHistoryTurns);
  const userText = String(msg?.text ?? '').trim();
  const attachments = Array.isArray(msg?.attachments) ? msg.attachments : [];

  const chosenMode = selectApiMode({ apiMode, baseUrl, webSearch });

  let result;
  if (chosenMode === 'responses') {
    try {
      result = await callResponsesApi({
        baseUrl,
        apiKey,
        model,
        systemInstruction,
        priorHistory,
        userText,
        attachments,
        webSearch,
        fetchImpl,
      });
    } catch (err) {
      if (apiMode === 'auto' && err instanceof OpenAiApiError && (err.status === 404 || err.status === 400)) {
        result = await callChatCompletionsApi({
          baseUrl,
          apiKey,
          model,
          systemInstruction,
          priorHistory,
          userText,
          attachments,
          fetchImpl,
        });
      } else {
        throw err;
      }
    }
  } else {
    result = await callChatCompletionsApi({
      baseUrl,
      apiKey,
      model,
      systemInstruction,
      priorHistory,
      userText,
      attachments,
      fetchImpl,
    });
  }

  if (result.empty) {
    return {
      replyText: '未检测到可处理的文本或附件内容。',
      model,
      apiUsed: chosenMode,
      usedSearch: false,
      sourcesCount: 0,
      nextHistory: priorHistory,
    };
  }

  const nextHistory = trimHistory([
    ...priorHistory,
    { role: 'user', content: result.userHistoryText },
    { role: 'assistant', content: result.rawText || result.replyText },
  ], maxHistoryTurns);

  return {
    replyText: result.replyText,
    model,
    apiUsed: result.apiUsed,
    usedSearch: result.usedSearch,
    sourcesCount: result.sources.length,
    nextHistory,
  };
}

export async function checkOpenAiConnection({ config, fetchImpl = fetch }) {
  const oCfg = config?.backends?.openai || {};
  const baseUrl = normalizeOpenAiBaseUrl(oCfg.baseUrl || DEFAULT_OPENAI_BASE_URL);
  const model = String(oCfg.model || DEFAULT_OPENAI_MODEL).trim();

  if (!isOpenAiConfigured(config)) {
    return {
      ok: false,
      baseUrl,
      model,
      error: isLocalBaseUrl(baseUrl)
        ? 'Local OpenAI endpoint unreachable'
        : 'OpenAI API Key is not configured. Run `set-openai --api-key <KEY>` or set OPENAI_API_KEY.',
    };
  }

  try {
    const res = await dispatchToOpenAi({
      config: {
        ...config,
        backends: {
          ...config.backends,
          openai: {
            ...oCfg,
            baseUrl,
            webSearch: false,
            systemInstruction: '',
          },
        },
      },
      session: { openaiHistory: [], webSearch: false },
      msg: { text: 'Reply with OK', attachments: [] },
      fetchImpl,
    });
    return {
      ok: true,
      baseUrl,
      model: res.model,
      apiUsed: res.apiUsed,
      reply: res.replyText,
    };
  } catch (err) {
    return {
      ok: false,
      baseUrl,
      model,
      error: err?.message || String(err),
    };
  }
}
