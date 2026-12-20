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
  assert.equal(isSenderAllowed(cfg, 'user123@im.wechat'), false);
});

test('wechat allowlist uses exact trimmed matching', () => {
  const cfg = createDefaultConfig();
  cfg.channels.wechat.allowlist = ['o9cq800kum_abc@im.wechat'];
  assert.equal(isSenderAllowed(cfg, 'o9cq800kum_abc@im.wechat'), true);
  assert.equal(isSenderAllowed(cfg, ' o9cq800kum_abc@im.wechat '), true);
  assert.equal(isSenderAllowed(cfg, 'O9CQ800KUM_ABC@im.wechat'), false);
  assert.equal(isSenderAllowed(cfg, 'stranger@im.wechat'), false);
});

test('saveConfig writes mode 0600 atomically and add/remove allowlist updates config', () => {
  const cfg = createDefaultConfig();
  cfg.channels.wechat.botToken = 'secret-token';
  saveConfig(cfg);

  const stat = fs.statSync(getConfigPath());
  assert.equal(stat.mode & 0o777, 0o600);

  const addRes = addAllowlistEntry('owner@im.wechat');
  assert.equal(addRes.added, true);
  assert.deepEqual(loadConfig().channels.wechat.allowlist, ['owner@im.wechat']);

  const dupRes = addAllowlistEntry('owner@im.wechat');
  assert.equal(dupRes.added, false);

  const rmRes = removeAllowlistEntry('owner@im.wechat');
  assert.equal(rmRes.removed, true);
  assert.deepEqual(loadConfig().channels.wechat.allowlist, []);
});
