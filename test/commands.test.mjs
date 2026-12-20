import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleCommand, parseCommand } from '../src/core/commands.mjs';

function makeMocks() {
  const calls = [];
  return {
    calls,
    stateOps: {
      clearSessionConversation: (key) => calls.push({ op: 'clear', key }),
      upsertSession: (key, patch) => calls.push({ op: 'upsert', key, patch }),
    },
  };
}

test('parseCommand parses slash commands and ignores normal text', () => {
  assert.equal(parseCommand('hello world'), null);
  assert.equal(parseCommand('/'), null);
  assert.deepEqual(parseCommand('/model pro'), { command: '/model', args: ['pro'], rawArgs: 'pro' });
  assert.deepEqual(parseCommand('/NEW'), { command: '/new', args: [], rawArgs: '' });
});

test('handleCommand supports /new, /reset, /status, /model, /help', () => {
  const config = { defaultModel: 'flash', channels: { wechat: { allowlist: ['u1'] } } };
  const state = { wechat: { auth_status: 'ok' } };
  const session = { sessionKey: 'wechat:u1', channel: 'wechat', conversationId: 'conv-1', model: '' };

  const m1 = makeMocks();
  const rNew = handleCommand({ parsed: parseCommand('/new'), session, config, state, stateOps: m1.stateOps });
  assert.equal(rNew.handled, true);
  assert.deepEqual(m1.calls, [{ op: 'clear', key: 'wechat:u1' }]);

  const m2 = makeMocks();
  const rReset = handleCommand({ parsed: parseCommand('/reset'), session, config, state, stateOps: m2.stateOps });
  assert.equal(rReset.handled, true);
  assert.deepEqual(m2.calls, [{ op: 'clear', key: 'wechat:u1' }]);

  const m3 = makeMocks();
  const rStatus = handleCommand({ parsed: parseCommand('/status'), session, config, state, stateOps: m3.stateOps });
  assert.equal(rStatus.handled, true);
  assert.match(rStatus.replyText, /conv-1/);
  assert.match(rStatus.replyText, /ok/);

  const m4 = makeMocks();
  const rModel = handleCommand({ parsed: parseCommand('/model pro'), session, config, state, stateOps: m4.stateOps });
  assert.equal(rModel.handled, true);
  assert.deepEqual(m4.calls, [{ op: 'upsert', key: 'wechat:u1', patch: { model: 'pro' } }]);

  const m5 = makeMocks();
  const rHelp = handleCommand({ parsed: parseCommand('/help'), session, config, state, stateOps: m5.stateOps });
  assert.equal(rHelp.handled, true);
  assert.match(rHelp.replyText, /\/new/);

  const mMenu = makeMocks();
  const rMenu = handleCommand({ parsed: parseCommand('/menu'), session, config, state, stateOps: mMenu.stateOps });
  assert.equal(rMenu.handled, true);
  assert.match(rMenu.replyText, /使用菜单/);

  const mStart = makeMocks();
  const rStart = handleCommand({ parsed: parseCommand('/start'), session, config, state, stateOps: mStart.stateOps });
  assert.equal(rStart.handled, true);
  assert.match(rStart.replyText, /使用方法/);

  const m6 = makeMocks();
  const rUnknown = handleCommand({ parsed: parseCommand('/unknown'), session, config, state, stateOps: m6.stateOps });
  assert.equal(rUnknown.handled, false);
});

test('handleCommand supports /backend openai, /search on|off, and OpenAI /model', () => {
  const noKeyCfg = {
    defaultBackend: 'antigravity',
    defaultModel: 'flash',
    backends: { openai: { apiKey: '', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', webSearch: false } },
    channels: { wechat: { allowlist: ['u1'] } },
  };
  const withKeyCfg = {
    ...noKeyCfg,
    backends: { openai: { apiKey: 'sk-ok', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', webSearch: false } },
  };
  const localCfg = {
    ...noKeyCfg,
    backends: { openai: { apiKey: '', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b', webSearch: false } },
  };
  const state = { wechat: { auth_status: 'ok' } };
  const session = { sessionKey: 'wechat:u1', channel: 'wechat', backend: '', conversationId: '', model: '', openaiModel: '', webSearch: null, openaiHistory: [] };

  const mBlocked = makeMocks();
  const rBlocked = handleCommand({ parsed: parseCommand('/backend openai'), session, config: noKeyCfg, state, stateOps: mBlocked.stateOps });
  assert.equal(rBlocked.handled, true);
  assert.match(rBlocked.replyText, /尚未配置/);
  assert.equal(mBlocked.calls.length, 0);

  const mKeyOk = makeMocks();
  const rKeyOk = handleCommand({ parsed: parseCommand('/backend openai'), session, config: withKeyCfg, state, stateOps: mKeyOk.stateOps });
  assert.equal(rKeyOk.handled, true);
  assert.deepEqual(mKeyOk.calls, [{ op: 'upsert', key: 'wechat:u1', patch: { backend: 'openai' } }]);

  const mLocalOk = makeMocks();
  const rLocalOk = handleCommand({ parsed: parseCommand('/backend openai'), session, config: localCfg, state, stateOps: mLocalOk.stateOps });
  assert.equal(rLocalOk.handled, true);
  assert.deepEqual(mLocalOk.calls, [{ op: 'upsert', key: 'wechat:u1', patch: { backend: 'openai' } }]);

  const mSearch = makeMocks();
  const rSearch = handleCommand({ parsed: parseCommand('/search on'), session: { ...session, backend: 'openai' }, config: withKeyCfg, state, stateOps: mSearch.stateOps });
  assert.equal(rSearch.handled, true);
  assert.deepEqual(mSearch.calls, [{ op: 'upsert', key: 'wechat:u1', patch: { webSearch: true } }]);

  const mModel = makeMocks();
  const rModel = handleCommand({ parsed: parseCommand('/model gpt-4o'), session: { ...session, backend: 'openai' }, config: withKeyCfg, state, stateOps: mModel.stateOps });
  assert.equal(rModel.handled, true);
  assert.deepEqual(mModel.calls, [{ op: 'upsert', key: 'wechat:u1', patch: { openaiModel: 'gpt-4o' } }]);
});

test('handleCommand supports /backend codex, /status, and Codex /model', () => {
  const missingCfg = {
    defaultBackend: 'antigravity',
    defaultModel: 'flash',
    backends: {
      codex: { bin: '/nonexistent/path/to/codex', workspace: '/tmp', model: 'gpt-5-codex', sandbox: 'workspace-write', fullAuto: false },
      openai: { apiKey: '', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', webSearch: false },
    },
    channels: { wechat: { allowlist: ['u1'] } },
  };
  const readyCfg = {
    ...missingCfg,
    backends: {
      ...missingCfg.backends,
      codex: { ...missingCfg.backends.codex, bin: process.execPath },
    },
  };
  const state = { wechat: { auth_status: 'ok' } };
  const session = { sessionKey: 'wechat:u1', channel: 'wechat', backend: '', codexThreadId: 'thr-9', codexModel: '', model: '' };

  const mBlocked = makeMocks();
  const rBlocked = handleCommand({ parsed: parseCommand('/backend codex'), session, config: missingCfg, state, stateOps: mBlocked.stateOps });
  assert.equal(rBlocked.handled, true);
  assert.match(rBlocked.replyText, /未检测到本机 Codex CLI/);
  assert.equal(mBlocked.calls.length, 0);

  const mReady = makeMocks();
  const rReady = handleCommand({ parsed: parseCommand('/backend codex'), session, config: readyCfg, state, stateOps: mReady.stateOps });
  assert.equal(rReady.handled, true);
  assert.deepEqual(mReady.calls, [{ op: 'upsert', key: 'wechat:u1', patch: { backend: 'codex' } }]);

  const mStatus = makeMocks();
  const rStatus = handleCommand({
    parsed: parseCommand('/status'),
    session: { ...session, backend: 'codex' },
    config: readyCfg,
    state,
    stateOps: mStatus.stateOps,
  });
  assert.equal(rStatus.handled, true);
  assert.match(rStatus.replyText, /thr-9/);
  assert.match(rStatus.replyText, /gpt-5-codex/);

  const mModel = makeMocks();
  const rModel = handleCommand({
    parsed: parseCommand('/model o3'),
    session: { ...session, backend: 'codex' },
    config: readyCfg,
    state,
    stateOps: mModel.stateOps,
  });
  assert.equal(rModel.handled, true);
  assert.deepEqual(mModel.calls, [{ op: 'upsert', key: 'wechat:u1', patch: { codexModel: 'o3' } }]);
});
