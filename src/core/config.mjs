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

export function createDefaultConfig() {
  return {
    defaultBackend: 'antigravity',
    defaultModel: 'flash',
    defaultWorkspace: '',
    backends: {
      gemini: {
        apiKey: '',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-flash',
        googleSearch: true,
        systemInstruction: 'You are a helpful AI assistant replying over WeChat / iMessage. Keep replies concise and mobile-friendly.',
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
      },
      imessage: {
        enabled: false,
        pollIntervalMs: 2000,
        allowSelfChat: false,
        selfPrefix: '@ag',
        allowlist: [],
      },
    },
  };
}

function mergeConfig(raw) {
  const base = createDefaultConfig();
  if (!raw || typeof raw !== 'object') return base;
  const rawBackend = typeof raw.defaultBackend === 'string' ? raw.defaultBackend.trim().toLowerCase() : '';
  const defaultBackend = rawBackend === 'gemini' || rawBackend === 'antigravity' ? rawBackend : base.defaultBackend;
  const rawGemini = raw.backends?.gemini && typeof raw.backends.gemini === 'object' ? raw.backends.gemini : {};
  const maxTurns = Number(rawGemini.maxHistoryTurns);

  return {
    defaultBackend,
    defaultModel: typeof raw.defaultModel === 'string' && raw.defaultModel.trim() ? raw.defaultModel.trim() : base.defaultModel,
    defaultWorkspace: typeof raw.defaultWorkspace === 'string' ? raw.defaultWorkspace : base.defaultWorkspace,
    backends: {
      gemini: {
        ...base.backends.gemini,
        ...rawGemini,
        apiKey: typeof rawGemini.apiKey === 'string' ? rawGemini.apiKey.trim() : base.backends.gemini.apiKey,
        baseUrl: typeof rawGemini.baseUrl === 'string' && rawGemini.baseUrl.trim()
          ? rawGemini.baseUrl.trim().replace(/\/+$/, '')
          : base.backends.gemini.baseUrl,
        model: typeof rawGemini.model === 'string' && rawGemini.model.trim()
          ? rawGemini.model.trim()
          : base.backends.gemini.model,
        googleSearch: typeof rawGemini.googleSearch === 'boolean' ? rawGemini.googleSearch : base.backends.gemini.googleSearch,
        systemInstruction: typeof rawGemini.systemInstruction === 'string'
          ? rawGemini.systemInstruction
          : base.backends.gemini.systemInstruction,
        maxHistoryTurns: Number.isFinite(maxTurns) && maxTurns > 0 ? Math.min(Math.floor(maxTurns), 100) : base.backends.gemini.maxHistoryTurns,
      },
    },
    channels: {
      wechat: {
        ...base.channels.wechat,
        ...(raw.channels?.wechat && typeof raw.channels.wechat === 'object' ? raw.channels.wechat : {}),
        allowlist: Array.isArray(raw.channels?.wechat?.allowlist)
          ? raw.channels.wechat.allowlist.map((v) => String(v).trim()).filter(Boolean)
          : [],
      },
      imessage: {
        ...base.channels.imessage,
        ...(raw.channels?.imessage && typeof raw.channels.imessage === 'object' ? raw.channels.imessage : {}),
        allowlist: Array.isArray(raw.channels?.imessage?.allowlist)
          ? raw.channels.imessage.allowlist.map((v) => String(v).trim()).filter(Boolean)
          : [],
      },
    },
  };
}

export function resolveGeminiApiKey(config) {
  return (
    config?.backends?.gemini?.apiKey
    || process.env.GEMINI_API_KEY
    || process.env.GOOGLE_API_KEY
    || ''
  ).trim();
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
  const resolvedKey = resolveGeminiApiKey(c);
  const storedKey = c.backends.gemini.apiKey;
  return {
    ...c,
    backends: {
      ...c.backends,
      gemini: {
        ...c.backends.gemini,
        apiKey: storedKey
          ? `${storedKey.slice(0, 6)}...(${storedKey.length} chars)`
          : '',
        hasApiKey: Boolean(resolvedKey),
        apiKeySource: storedKey ? 'config' : (resolvedKey ? 'env' : 'none'),
      },
    },
    channels: {
      ...c.channels,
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

export function normalizeIdentifier(channel, rawId) {
  const val = String(rawId ?? '').trim();
  if (!val) return '';
  if (val === '*') return '*';

  if (channel === 'wechat') {
    return val;
  }

  if (channel === 'imessage') {
    if (val.includes('@')) {
      return val.toLowerCase();
    }
    // Phone number: keep optional leading + and digits only.
    const hasPlus = val.startsWith('+');
    const digits = val.replace(/\D+/g, '');
    if (!digits) return val.toLowerCase();
    return hasPlus ? `+${digits}` : digits;
  }

  return val;
}

function phonesMatch(normalizedA, normalizedB) {
  if (normalizedA === normalizedB) return true;
  const digitsA = normalizedA.replace(/\D+/g, '');
  const digitsB = normalizedB.replace(/\D+/g, '');
  if (!digitsA || !digitsB) return false;
  if (digitsA === digitsB) return true;

  // Match if one omits country code and the shorter side is 10-11 digits.
  const minLen = Math.min(digitsA.length, digitsB.length);
  if (minLen >= 10 && minLen <= 11) {
    if (digitsA.endsWith(digitsB) || digitsB.endsWith(digitsA)) {
      return true;
    }
  }
  return false;
}

export function isSenderAllowed(config, channel, senderId) {
  const ch = config?.channels?.[channel];
  if (!ch || !Array.isArray(ch.allowlist) || ch.allowlist.length === 0) {
    return false; // Default-deny.
  }

  const normalizedSender = normalizeIdentifier(channel, senderId);
  if (!normalizedSender) return false;

  for (const entry of ch.allowlist) {
    const normalizedEntry = normalizeIdentifier(channel, entry);
    if (!normalizedEntry) continue;
    if (normalizedEntry === '*') return true;

    if (channel === 'imessage' && !normalizedSender.includes('@') && !normalizedEntry.includes('@')) {
      if (phonesMatch(normalizedSender, normalizedEntry)) return true;
    } else if (normalizedSender === normalizedEntry) {
      return true;
    }
  }
  return false;
}

export function addAllowlistEntry(channel, rawId) {
  const cfg = loadConfig();
  const ch = cfg.channels[channel];
  if (!ch) throw new Error(`Unknown channel: ${channel}`);
  const trimmed = String(rawId ?? '').trim();
  if (!trimmed) throw new Error('Identifier cannot be empty');

  const normalized = normalizeIdentifier(channel, trimmed);
  const exists = ch.allowlist.some((entry) => normalizeIdentifier(channel, entry) === normalized);
  if (!exists) {
    ch.allowlist.push(normalized);
    saveConfig(cfg);
  }
  return { added: !exists, identifier: normalized, allowlist: [...ch.allowlist] };
}

export function removeAllowlistEntry(channel, rawId) {
  const cfg = loadConfig();
  const ch = cfg.channels[channel];
  if (!ch) throw new Error(`Unknown channel: ${channel}`);
  const normalized = normalizeIdentifier(channel, rawId);
  const before = ch.allowlist.length;
  ch.allowlist = ch.allowlist.filter((entry) => normalizeIdentifier(channel, entry) !== normalized);
  const removed = ch.allowlist.length !== before;
  if (removed) saveConfig(cfg);
  return { removed, identifier: normalized, allowlist: [...ch.allowlist] };
}
