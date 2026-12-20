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

  const m6 = makeMocks();
  const rUnknown = handleCommand({ parsed: parseCommand('/unknown'), session, config, state, stateOps: m6.stateOps });
  assert.equal(rUnknown.handled, false);
});
