import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  addAllowlistEntry,
  createDefaultConfig,
  getConfigPath,
  isSenderAllowed,
  loadConfig,
  normalizeIdentifier,
  removeAllowlistEntry,
  saveConfig,
} from '../src/core/config.mjs';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-cfg-'));
  process.env.IM_BRIDGE_DATA_DIR = tmpDir;
});

afterEach(() => {
  delete process.env.IM_BRIDGE_DATA_DIR;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('default-deny allowlist blocks everyone when empty', () => {
  const cfg = createDefaultConfig();
  assert.equal(isSenderAllowed(cfg, 'wechat', 'user123@im.wechat'), false);
  assert.equal(isSenderAllowed(cfg, 'imessage', '+8613800138000'), false);
});

test('phone and email normalization matches correctly for iMessage', () => {
  assert.equal(normalizeIdentifier('imessage', '  User@Example.COM '), 'user@example.com');
  assert.equal(normalizeIdentifier('imessage', '+86 138-0013-8000'), '+8613800138000');

  const cfg = createDefaultConfig();
  cfg.channels.imessage.allowlist = ['+86 138-0013-8000', 'Alice@Apple.com'];

  assert.equal(isSenderAllowed(cfg, 'imessage', '+8613800138000'), true);
  assert.equal(isSenderAllowed(cfg, 'imessage', '13800138000'), true);
  assert.equal(isSenderAllowed(cfg, 'imessage', 'alice@apple.com'), true);
  assert.equal(isSenderAllowed(cfg, 'imessage', '+8613900000000'), false);
});

test('wechat allowlist uses exact trimmed matching', () => {
  const cfg = createDefaultConfig();
  cfg.channels.wechat.allowlist = ['o9cq800kum_abc@im.wechat'];
  assert.equal(isSenderAllowed(cfg, 'wechat', 'o9cq800kum_abc@im.wechat'), true);
  assert.equal(isSenderAllowed(cfg, 'wechat', 'O9CQ800KUM_ABC@im.wechat'), false);
});

test('saveConfig writes mode 0600 atomically and add/remove allowlist updates config', () => {
  const cfg = createDefaultConfig();
  cfg.channels.wechat.botToken = 'secret-token';
  saveConfig(cfg);

  const stat = fs.statSync(getConfigPath());
  assert.equal(stat.mode & 0o777, 0o600);

  const addRes = addAllowlistEntry('imessage', '+86 138-0013-8000');
  assert.equal(addRes.added, true);
  assert.deepEqual(loadConfig().channels.imessage.allowlist, ['+8613800138000']);

  const dupRes = addAllowlistEntry('imessage', '+8613800138000');
  assert.equal(dupRes.added, false);

  const rmRes = removeAllowlistEntry('imessage', '+8613800138000');
  assert.equal(rmRes.removed, true);
  assert.deepEqual(loadConfig().channels.imessage.allowlist, []);
});
