import fs from 'node:fs';
import { ensureDataDir, getStatePath, normalizeIdentifier, writeFileAtomic } from './config.mjs';

const MAX_RECENT_SENT = 50;

export function createDefaultState() {
  return {
    wechat: {
      get_updates_buf: '',
      auth_status: 'unconfigured',
      last_poll_at: 0,
      last_error: '',
    },
    imessage: {
      last_rowid: null,
      last_poll_at: 0,
      last_error: '',
      recent_sent: [],
    },
    sessions: {},
  };
}

function mergeState(raw) {
  const base = createDefaultState();
  if (!raw || typeof raw !== 'object') return base;
  return {
    wechat: {
      ...base.wechat,
      ...(raw.wechat && typeof raw.wechat === 'object' ? raw.wechat : {}),
    },
    imessage: {
      ...base.imessage,
      ...(raw.imessage && typeof raw.imessage === 'object' ? raw.imessage : {}),
      recent_sent: Array.isArray(raw.imessage?.recent_sent) ? raw.imessage.recent_sent.slice(-MAX_RECENT_SENT) : [],
    },
    sessions: raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
  };
}

export function loadState() {
  const statePath = getStatePath();
  if (!fs.existsSync(statePath)) {
    return createDefaultState();
  }
  try {
    return mergeState(JSON.parse(fs.readFileSync(statePath, 'utf8')));
  } catch {
    return createDefaultState();
  }
}

export function saveState(state) {
  ensureDataDir();
  const merged = mergeState(state);
  writeFileAtomic(getStatePath(), `${JSON.stringify(merged, null, 2)}\n`, 0o600);
  return merged;
}

export function getSession(sessionKey) {
  const state = loadState();
  return state.sessions[sessionKey] || null;
}

export function upsertSession(sessionKey, patch) {
  const state = loadState();
  const prev = state.sessions[sessionKey] || {
    sessionKey,
    channel: '',
    target: '',
    backend: '',
    conversationId: '',
    contextToken: '',
    model: '',
    geminiModel: '',
    googleSearch: null,
    geminiHistory: [],
    lastInboundAt: 0,
    lastOutboundAt: 0,
    lastInboundMsgId: '',
  };
  const next = { ...prev, ...patch, sessionKey };
  state.sessions[sessionKey] = next;
  saveState(state);
  return next;
}

export function clearSessionConversation(sessionKey) {
  return upsertSession(sessionKey, { conversationId: '', geminiHistory: [] });
}

export function findLatestSessionForTarget(channel, target) {
  const state = loadState();
  const candidates = Object.values(state.sessions).filter(
    (s) => s.channel === channel && s.target === target,
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.lastInboundAt || 0) - (a.lastInboundAt || 0));
  return candidates[0];
}

export function listSessions(channelFilter = '') {
  const state = loadState();
  const now = Date.now();
  const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
  return Object.values(state.sessions)
    .filter((s) => (!channelFilter ? true : s.channel === channelFilter))
    .sort((a, b) => Math.max(b.lastInboundAt || 0, b.lastOutboundAt || 0) - Math.max(a.lastInboundAt || 0, a.lastOutboundAt || 0))
    .map((s) => {
      const { geminiHistory, ...rest } = s;
      return {
        ...rest,
        geminiHistoryTurns: Math.floor((Array.isArray(geminiHistory) ? geminiHistory.length : 0) / 2),
        wechatWindowActive: s.channel === 'wechat'
          ? Boolean(s.contextToken && s.lastInboundAt && now - s.lastInboundAt < TWENTY_FOUR_HOURS_MS)
          : undefined,
      };
    });
}

export function recordOutboundMessage(channel, target, text, sessionKey = '') {
  const state = loadState();
  const now = Date.now();
  const resolvedKey = sessionKey || `${channel}:${target}`;
  const prev = state.sessions[resolvedKey];
  if (prev) {
    state.sessions[resolvedKey] = {
      ...prev,
      lastOutboundAt: now,
    };
  } else {
    state.sessions[resolvedKey] = {
      sessionKey: resolvedKey,
      channel,
      target,
      conversationId: '',
      contextToken: '',
      model: '',
      lastInboundAt: 0,
      lastOutboundAt: now,
      lastInboundMsgId: '',
    };
  }

  if (channel === 'imessage') {
    const snippet = String(text ?? '').trim();
    state.imessage.recent_sent.push({
      target,
      text: snippet,
      at: now,
    });
    if (state.imessage.recent_sent.length > MAX_RECENT_SENT) {
      state.imessage.recent_sent = state.imessage.recent_sent.slice(-MAX_RECENT_SENT);
    }
  }

  saveState(state);
  return state.sessions[resolvedKey];
}

function stripChatGuidPrefix(id) {
  return String(id ?? '').trim().replace(/^(?:iMessage|SMS|any);[+-];/i, '');
}

export function isRecentlySentByBot(target, text, windowMs = 120_000) {
  const state = loadState();
  const now = Date.now();
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return false;

  const normTarget = normalizeIdentifier('imessage', stripChatGuidPrefix(target));

  return state.imessage.recent_sent.some((entry) => {
    if (now - (entry.at || 0) > windowMs) return false;
    if (entry.target && target) {
      const normEntryTarget = normalizeIdentifier('imessage', stripChatGuidPrefix(entry.target));
      if (entry.target !== target && normEntryTarget !== normTarget) return false;
    }
    return entry.text === trimmed;
  });
}

export function updateWechatState(patch) {
  const state = loadState();
  state.wechat = { ...state.wechat, ...patch };
  saveState(state);
  return state.wechat;
}

export function updateIMessageState(patch) {
  const state = loadState();
  state.imessage = { ...state.imessage, ...patch };
  saveState(state);
  return state.imessage;
}
