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
    defaultModel: 'flash',
    defaultWorkspace: '',
    channels: {
      wechat: {
        enabled: false,
        baseUrl: 'https://ilinkai.weixin.qq.com',
        botToken: '',
        botId: '',
        ownerUserId: '',
        allowlist: [],
      },
    },
  };
}

function mergeConfig(raw) {
  const base = createDefaultConfig();
  if (!raw || typeof raw !== 'object') return base;
  return {
    defaultModel: typeof raw.defaultModel === 'string' && raw.defaultModel.trim() ? raw.defaultModel.trim() : base.defaultModel,
    defaultWorkspace: typeof raw.defaultWorkspace === 'string' ? raw.defaultWorkspace : base.defaultWorkspace,
    channels: {
      wechat: {
        ...base.channels.wechat,
        ...(raw.channels?.wechat && typeof raw.channels.wechat === 'object' ? raw.channels.wechat : {}),
        allowlist: Array.isArray(raw.channels?.wechat?.allowlist)
          ? raw.channels.wechat.allowlist.map((v) => String(v).trim()).filter(Boolean)
          : [],
      },
    },
  };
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
  return {
    ...c,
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
