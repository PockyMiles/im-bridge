import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getDataDir() {
  return process.env.IM_BRIDGE_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'im-bridge');
}

export function getConfigPath() {
  return path.join(getDataDir(), 'config.json');
}

export function getStatePath() {
  return path.join(getDataDir(), 'state.json');
}

export function getMediaDir(sub = 'inbound') {
  return path.join(getDataDir(), 'media', sub);
}

export function getLogPath() {
  return path.join(getDataDir(), 'bridge.log');
}

export function ensureDataDir() {
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(getMediaDir('inbound'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(getMediaDir('outbound'), { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Ignore on filesystems that don't support chmod.
  }
  return dir;
}

export function writeFileAtomic(filePath, content, mode = 0o600) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode });
  try {
    fs.chmodSync(tmpPath, mode);
  } catch {
    // Ignore.
  }
  fs.renameSync(tmpPath, filePath);
}

export function normalizeOpenAiBaseUrl(rawUrl) {
  const fallback = 'https://api.openai.com/v1';
  const trimmed = String(rawUrl || fallback).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed);
    if (!parsed.pathname || parsed.pathname === '/') {
      parsed.pathname = '/v1';
      return parsed.toString().replace(/\/+$/, '');
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

export function isLocalBaseUrl(rawUrl) {
  try {
    const host = new URL(normalizeOpenAiBaseUrl(rawUrl)).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === '0.0.0.0';
  } catch {
    return false;
  }
}

export function createDefaultConfig() {
  return {
    defaultBackend: 'antigravity',
    defaultModel: 'flash',
    defaultWorkspace: '',
    backends: {
      openai: {
        apiKey: '',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiMode: 'auto',
        webSearch: false,
        systemInstruction: 'You are a helpful AI assistant replying over WeChat. Keep replies concise and mobile-friendly.',
        maxHistoryTurns: 20,
      },
    },
    channels: {
      wechat: {
        enabled: false,
        baseUrl: 'https://ilinkai.weixin.qq.com',
        botToken: '',
        botId: '',
        ownerUserId: '',
        allowlist: [],
        sendMenuOnConnect: true,
      },
    },
  };
}

function mergeConfig(raw) {
  const base = createDefaultConfig();
  if (!raw || typeof raw !== 'object') return base;
  const rawBackend = typeof raw.defaultBackend === 'string' ? raw.defaultBackend.trim().toLowerCase() : '';
  const defaultBackend = rawBackend === 'openai' || rawBackend === 'antigravity' ? rawBackend : base.defaultBackend;
  const rawOpenAi = raw.backends?.openai && typeof raw.backends.openai === 'object' ? raw.backends.openai : {};
  const rawMode = typeof rawOpenAi.apiMode === 'string' ? rawOpenAi.apiMode.trim().toLowerCase() : '';
  const apiMode = rawMode === 'auto' || rawMode === 'chat' || rawMode === 'responses' ? rawMode : base.backends.openai.apiMode;
  const maxTurns = Number(rawOpenAi.maxHistoryTurns);

  return {
    defaultBackend,
    defaultModel: typeof raw.defaultModel === 'string' && raw.defaultModel.trim() ? raw.defaultModel.trim() : base.defaultModel,
    defaultWorkspace: typeof raw.defaultWorkspace === 'string' ? raw.defaultWorkspace : base.defaultWorkspace,
    backends: {
      openai: {
        ...base.backends.openai,
        ...rawOpenAi,
        apiKey: typeof rawOpenAi.apiKey === 'string' ? rawOpenAi.apiKey.trim() : base.backends.openai.apiKey,
        baseUrl: normalizeOpenAiBaseUrl(rawOpenAi.baseUrl || base.backends.openai.baseUrl),
        model: typeof rawOpenAi.model === 'string' && rawOpenAi.model.trim()
          ? rawOpenAi.model.trim()
          : base.backends.openai.model,
        apiMode,
        webSearch: typeof rawOpenAi.webSearch === 'boolean' ? rawOpenAi.webSearch : base.backends.openai.webSearch,
        systemInstruction: typeof rawOpenAi.systemInstruction === 'string'
          ? rawOpenAi.systemInstruction
          : base.backends.openai.systemInstruction,
        maxHistoryTurns: Number.isFinite(maxTurns) && maxTurns > 0 ? Math.min(Math.floor(maxTurns), 100) : base.backends.openai.maxHistoryTurns,
      },
    },
    channels: {
      wechat: {
        ...base.channels.wechat,
        ...(raw.channels?.wechat && typeof raw.channels.wechat === 'object' ? raw.channels.wechat : {}),
        allowlist: Array.isArray(raw.channels?.wechat?.allowlist)
          ? raw.channels.wechat.allowlist.map((v) => String(v).trim()).filter(Boolean)
          : [],
        sendMenuOnConnect: typeof raw.channels?.wechat?.sendMenuOnConnect === 'boolean'
          ? raw.channels.wechat.sendMenuOnConnect
          : base.channels.wechat.sendMenuOnConnect,
      },
    },
  };
}

export function resolveOpenAiApiKey(config) {
  return (config?.backends?.openai?.apiKey || process.env.OPENAI_API_KEY || '').trim();
}

export function isOpenAiConfigured(config) {
  return Boolean(resolveOpenAiApiKey(config)) || isLocalBaseUrl(config?.backends?.openai?.baseUrl);
}

export function loadConfig() {
  const configPath = getConfigPath();
  if (!fs.existsSync(configPath)) {
    return createDefaultConfig();
  }
  const text = fs.readFileSync(configPath, 'utf8');
  return mergeConfig(JSON.parse(text));
}

export function saveConfig(config) {
  ensureDataDir();
  const merged = mergeConfig(config);
  writeFileAtomic(getConfigPath(), `${JSON.stringify(merged, null, 2)}\n`, 0o600);
  return merged;
}

export function redactConfig(config) {
  const c = mergeConfig(config);
  const storedKey = c.backends.openai.apiKey;
  const resolvedKey = resolveOpenAiApiKey(c);
  return {
    ...c,
    backends: {
      openai: {
        ...c.backends.openai,
        apiKey: storedKey
          ? `${storedKey.slice(0, 6)}...(${storedKey.length} chars)`
          : '',
        hasApiKey: Boolean(resolvedKey),
        apiKeySource: storedKey ? 'config' : (resolvedKey ? 'env' : 'none'),
      },
    },
    channels: {
      wechat: {
        ...c.channels.wechat,
        botToken: c.channels.wechat.botToken
          ? `${c.channels.wechat.botToken.slice(0, 6)}...(${c.channels.wechat.botToken.length} chars)`
          : '',
        hasBotToken: Boolean(c.channels.wechat.botToken),
      },
    },
  };
}

export function normalizeWechatId(rawId) {
  const val = String(rawId ?? '').trim();
  return val;
}

// Keep alias for compatibility with login.mjs if called with ('wechat', id) or (id).
export function normalizeIdentifier(channelOrId, maybeId) {
  return normalizeWechatId(maybeId === undefined ? channelOrId : maybeId);
}

export function isSenderAllowed(config, senderOrChannel, maybeSenderId) {
  const senderId = maybeSenderId === undefined ? senderOrChannel : maybeSenderId;
  const allowlist = config?.channels?.wechat?.allowlist;
  if (!Array.isArray(allowlist) || allowlist.length === 0) {
    return false; // Default-deny.
  }

  const normalizedSender = normalizeWechatId(senderId);
  if (!normalizedSender) return false;

  for (const entry of allowlist) {
    const normalizedEntry = normalizeWechatId(entry);
    if (!normalizedEntry) continue;
    if (normalizedEntry === '*' || normalizedSender === normalizedEntry) {
      return true;
    }
  }
  return false;
}

export function addAllowlistEntry(rawId) {
  const cfg = loadConfig();
  const list = cfg.channels.wechat.allowlist;
  const normalized = normalizeWechatId(rawId);
  if (!normalized) throw new Error('Identifier cannot be empty');

  const exists = list.some((entry) => normalizeWechatId(entry) === normalized);
  if (!exists) {
    list.push(normalized);
    saveConfig(cfg);
  }
  return { added: !exists, identifier: normalized, allowlist: [...list] };
}

export function removeAllowlistEntry(rawId) {
  const cfg = loadConfig();
  const list = cfg.channels.wechat.allowlist;
  const normalized = normalizeWechatId(rawId);
  const before = list.length;
  cfg.channels.wechat.allowlist = list.filter((entry) => normalizeWechatId(entry) !== normalized);
  const removed = cfg.channels.wechat.allowlist.length !== before;
  if (removed) saveConfig(cfg);
  return { removed, identifier: normalized, allowlist: [...cfg.channels.wechat.allowlist] };
}
