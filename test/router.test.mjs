import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createDefaultConfig, saveConfig } from '../src/core/config.mjs';
import { createRouter } from '../src/core/router.mjs';
import { getSession } from '../src/core/state.mjs';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-router-'));
  process.env.IM_BRIDGE_DATA_DIR = tmpDir;
});

afterEach(() => {
  delete process.env.IM_BRIDGE_DATA_DIR;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('router enforces allowlist, persists context_token, handles /new, and routes new vs follow-up', async () => {
  const cfg = createDefaultConfig();
  cfg.channels.wechat.enabled = true;
  cfg.channels.wechat.allowlist = ['owner@im.wechat'];
  saveConfig(cfg);

  const dispatched = [];
  const sent = [];

  const router = createRouter({
    dispatcher: async ({ session, prompt, model }) => {
      dispatched.push({ conversationId: session.conversationId, prompt, model });
      return session.conversationId
        ? { conversationId: session.conversationId, created: false }
        : { conversationId: `conv-${dispatched.length}`, created: true };
    },
    fallbackWatcher: () => ({ cancel: () => {} }),
    senders: {
      wechat: async (payload) => sent.push(payload),
    },
  });

  // 1. Blocked non-allowlisted sender
  const rBlocked = await router.handleInboundMessage({
    channel: 'wechat',
    senderId: 'stranger@im.wechat',
    target: 'stranger@im.wechat',
    sessionKey: 'wechat:stranger@im.wechat',
    text: 'hello',
    attachments: [],
    contextToken: 'ctx-bad',
  });
  assert.equal(rBlocked.status, 'denied');
  assert.equal(dispatched.length, 0);

  // 2. First allowlisted message creates conversation & stores contextToken
  const r1 = await router.handleInboundMessage({
    channel: 'wechat',
    senderId: 'owner@im.wechat',
    target: 'owner@im.wechat',
    sessionKey: 'wechat:owner@im.wechat',
    text: 'Summarize today',
    attachments: [{ path: '/tmp/a.png', kind: 'image', fileName: 'a.png' }],
    contextToken: 'ctx-1',
  });
  assert.equal(r1.status, 'dispatched');
  assert.equal(r1.conversationId, 'conv-1');
  assert.equal(r1.created, true);
  assert.match(dispatched[0].prompt, /channel=wechat/);
  assert.match(dispatched[0].prompt, /\/tmp\/a\.png/);
  assert.equal(getSession('wechat:owner@im.wechat').contextToken, 'ctx-1');

  // 3. Follow-up message reuses conv-1 and updates contextToken
  const r2 = await router.handleInboundMessage({
    channel: 'wechat',
    senderId: 'owner@im.wechat',
    target: 'owner@im.wechat',
    sessionKey: 'wechat:owner@im.wechat',
    text: 'More details',
    attachments: [],
    contextToken: 'ctx-2',
  });
  assert.equal(r2.created, false);
  assert.equal(dispatched[1].conversationId, 'conv-1');
  assert.equal(getSession('wechat:owner@im.wechat').contextToken, 'ctx-2');

  // 4. /new resets conversationId without dispatching
  const rNew = await router.handleInboundMessage({
    channel: 'wechat',
    senderId: 'owner@im.wechat',
    target: 'owner@im.wechat',
    sessionKey: 'wechat:owner@im.wechat',
    text: '/new',
    attachments: [],
    contextToken: 'ctx-3',
  });
  assert.equal(rNew.status, 'command');
  assert.equal(getSession('wechat:owner@im.wechat').conversationId, '');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].contextToken, 'ctx-3');
  assert.equal(dispatched.length, 2);

  // 5. Next message creates a fresh conversation
  const r3 = await router.handleInboundMessage({
    channel: 'wechat',
    senderId: 'owner@im.wechat',
    target: 'owner@im.wechat',
    sessionKey: 'wechat:owner@im.wechat',
    text: 'Start over',
    attachments: [],
    contextToken: 'ctx-4',
  });
  assert.equal(r3.created, true);
  assert.equal(r3.conversationId, 'conv-3');
});

test('router switches session to OpenAI backend, persists openaiHistory, replies directly, and /new clears it', async () => {
  const cfg = createDefaultConfig();
  cfg.channels.wechat.enabled = true;
  cfg.channels.wechat.allowlist = ['owner@im.wechat'];
  cfg.backends.openai.apiKey = 'sk-router-test';
  saveConfig(cfg);

  const agCalls = [];
  const openaiCalls = [];
  const sent = [];

  const router = createRouter({
    dispatcher: async () => {
      agCalls.push(1);
      return { conversationId: 'conv-ag', created: true };
    },
    openaiDispatcher: async ({ msg, session }) => {
      openaiCalls.push({ text: msg.text, historyLen: session.openaiHistory?.length || 0 });
      return {
        replyText: `OpenAI reply: ${msg.text}`,
        model: 'gpt-4o-mini',
        apiUsed: 'chat',
        usedSearch: false,
        nextHistory: [
          ...(session.openaiHistory || []),
          { role: 'user', content: msg.text },
          { role: 'assistant', content: `OpenAI reply: ${msg.text}` },
        ],
      };
    },
    fallbackWatcher: () => ({ cancel: () => {} }),
    senders: {
      wechat: async (payload) => sent.push(payload),
    },
  });

  await router.handleInboundMessage({
    channel: 'wechat',
    senderId: 'owner@im.wechat',
    target: 'owner@im.wechat',
    sessionKey: 'wechat:owner@im.wechat',
    text: '/backend openai',
    attachments: [],
    contextToken: 'ctx-o1',
  });

  const r1 = await router.handleInboundMessage({
    channel: 'wechat',
    senderId: 'owner@im.wechat',
    target: 'owner@im.wechat',
    sessionKey: 'wechat:owner@im.wechat',
    text: 'Hello OpenAI',
    attachments: [],
    contextToken: 'ctx-o2',
  });

  assert.equal(r1.status, 'replied');
  assert.equal(r1.backend, 'openai');
  assert.equal(agCalls.length, 0);
  assert.equal(openaiCalls.length, 1);
  assert.equal(sent[sent.length - 1].text, 'OpenAI reply: Hello OpenAI');
  assert.equal(getSession('wechat:owner@im.wechat').openaiHistory.length, 2);

  await router.handleInboundMessage({
    channel: 'wechat',
    senderId: 'owner@im.wechat',
    target: 'owner@im.wechat',
    sessionKey: 'wechat:owner@im.wechat',
    text: '/new',
    attachments: [],
    contextToken: 'ctx-o3',
  });
  assert.equal(getSession('wechat:owner@im.wechat').openaiHistory.length, 0);
});
