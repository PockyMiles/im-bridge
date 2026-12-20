import fs from 'node:fs';
import { ensureDataDir, getStatePath, writeFileAtomic } from './config.mjs';

export function createDefaultState() {
  return {
    wechat: {
      get_updates_buf: '',
      auth_status: 'unconfigured',
      last_poll_at: 0,
      last_error: '',
      pending_welcome_menu: false,
      last_menu_sent_at: 0,
    },
    sessions: {},
  };
}

function mergeState(raw) {
  const base = createDefaultState();
  if (!raw || typeof raw !== 'object') return base;
  const sessions = {};
  if (raw.sessions && typeof raw.sessions === 'object') {
    for (const [key, value] of Object.entries(raw.sessions)) {
      if (!value || typeof value !== 'object') continue;
      if (value.channel && value.channel !== 'wechat') continue;
      sessions[key] = {
        sessionKey: value.sessionKey || key,
        channel: 'wechat',
        target: value.target || '',
        backend: value.backend || '',
        conversationId: value.conversationId || '',
        codexThreadId: value.codexThreadId || '',
        codexModel: value.codexModel || '',
        contextToken: value.contextToken || '',
        model: value.model || '',
        openaiModel: value.openaiModel || '',
        webSearch: typeof value.webSearch === 'boolean' ? value.webSearch : null,
        openaiHistory: Array.isArray(value.openaiHistory) ? value.openaiHistory : [],
        lastInboundAt: value.lastInboundAt || 0,
        lastOutboundAt: value.lastOutboundAt || 0,
        lastInboundMsgId: value.lastInboundMsgId || '',
      };
    }
  }
  return {
    wechat: {
      ...base.wechat,
      ...(raw.wechat && typeof raw.wechat === 'object' ? raw.wechat : {}),
    },
    sessions,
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
    channel: 'wechat',
    target: '',
    backend: '',
    conversationId: '',
    codexThreadId: '',
    codexModel: '',
    contextToken: '',
    model: '',
    openaiModel: '',
    webSearch: null,
    openaiHistory: [],
    lastInboundAt: 0,
    lastOutboundAt: 0,
    lastInboundMsgId: '',
  };
  const next = { ...prev, ...patch, sessionKey, channel: 'wechat' };
  state.sessions[sessionKey] = next;
  saveState(state);
  return next;
}

export function clearSessionConversation(sessionKey) {
  return upsertSession(sessionKey, { conversationId: '', openaiHistory: [], codexThreadId: '' });
}

export function findLatestSessionForTarget(target) {
  const state = loadState();
  const candidates = Object.values(state.sessions).filter(
    (s) => s.channel === 'wechat' && s.target === target,
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.lastInboundAt || 0) - (a.lastInboundAt || 0));
  return candidates[0];
}

export function listSessions() {
  const state = loadState();
  const now = Date.now();
  const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
  return Object.values(state.sessions)
    .sort((a, b) => Math.max(b.lastInboundAt || 0, b.lastOutboundAt || 0) - Math.max(a.lastInboundAt || 0, a.lastOutboundAt || 0))
    .map((s) => {
      const { openaiHistory, ...rest } = s;
      return {
        ...rest,
        openaiHistoryTurns: Math.floor((Array.isArray(openaiHistory) ? openaiHistory.length : 0) / 2),
        wechatWindowActive: Boolean(s.contextToken && s.lastInboundAt && now - s.lastInboundAt < TWENTY_FOUR_HOURS_MS),
      };
    });
}

export function recordOutboundMessage(target, text, sessionKey = '') {
  const state = loadState();
  const now = Date.now();
  const resolvedKey = sessionKey || `wechat:${target}`;
  const prev = state.sessions[resolvedKey];
  if (prev) {
    state.sessions[resolvedKey] = {
      ...prev,
      lastOutboundAt: now,
    };
  } else {
    state.sessions[resolvedKey] = {
      sessionKey: resolvedKey,
      channel: 'wechat',
      target,
      conversationId: '',
      contextToken: '',
      model: '',
      lastInboundAt: 0,
      lastOutboundAt: now,
      lastInboundMsgId: '',
    };
  }

  saveState(state);
  return state.sessions[resolvedKey];
}

export function updateWechatState(patch) {
  const state = loadState();
  state.wechat = { ...state.wechat, ...patch };
  saveState(state);
  return state.wechat;
}
