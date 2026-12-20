import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { trySendConnectMenu } from '../src/channels/wechat/adapter.mjs';
import { WechatApiError } from '../src/channels/wechat/client.mjs';
import { createDefaultConfig, saveConfig } from '../src/core/config.mjs';
import { buildConnectMenu } from '../src/core/menu.mjs';
import { loadState, upsertSession } from '../src/core/state.mjs';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-menu-'));
  process.env.IM_BRIDGE_DATA_DIR = tmpDir;
});

afterEach(() => {
  delete process.env.IM_BRIDGE_DATA_DIR;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('buildConnectMenu reflects active backend/model and includes commands & usage', () => {
  const cfg = createDefaultConfig();
  const agMenu = buildConnectMenu({ config: cfg, connected: true });
  assert.match(agMenu, /已连接/);
  assert.match(agMenu, /Antigravity（模型：flash）/);
  assert.match(agMenu, /\/menu/);
  assert.match(agMenu, /\/backend codex/);
  assert.match(agMenu, /\/backend openai/);
  assert.match(agMenu, /\/search on \| off/);
  assert.match(agMenu, /使用方法/);

  const codexMenu = buildConnectMenu({
    config: cfg,
    session: { backend: 'codex', codexModel: 'gpt-5-codex' },
    connected: false,
  });
  assert.match(codexMenu, /Codex（模型：gpt-5-codex）/);

  const oaMenu = buildConnectMenu({
    config: cfg,
    session: { backend: 'openai', openaiModel: 'gpt-4o' },
    connected: false,
  });
  assert.match(oaMenu, /使用菜单/);
  assert.match(oaMenu, /OpenAI（模型：gpt-4o）/);
});

test('trySendConnectMenu sends when 24h window active, enforces cooldown, defers when expired or missing, and skips when disabled', async () => {
  const cfg = createDefaultConfig();
  cfg.channels.wechat.enabled = true;
  cfg.channels.wechat.botToken = 'tok';
  cfg.channels.wechat.ownerUserId = 'owner@im.wechat';
  saveConfig(cfg);

  const sent = [];
  const mockSend = async (p) => sent.push(p);

  // No session yet -> deferred
  const rNoWin = await trySendConnectMenu({ config: cfg, sendWechat: mockSend, menuCooldownMs: 60_000 });
  assert.equal(rNoWin.sent, false);
  assert.equal(rNoWin.deferred, true);
  assert.equal(loadState().wechat.pending_welcome_menu, true);

  // Active 24h session -> sends once
  upsertSession('wechat:owner@im.wechat', {
    target: 'owner@im.wechat',
    contextToken: 'ctx-active',
    lastInboundAt: Date.now() - 1000,
  });
  const rSent = await trySendConnectMenu({ config: cfg, sendWechat: mockSend, menuCooldownMs: 60_000 });
  assert.equal(rSent.sent, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /已连接/);
  assert.equal(loadState().wechat.pending_welcome_menu, false);
  assert.ok(loadState().wechat.last_menu_sent_at > 0);

  // Immediate retry -> skipped due to cooldown
  const rCool = await trySendConnectMenu({ config: cfg, sendWechat: mockSend, menuCooldownMs: 60_000 });
  assert.equal(rCool.sent, false);
  assert.equal(rCool.reason, 'cooldown');
  assert.equal(sent.length, 1);

  // -2 window expired -> deferred
  const rExp = await trySendConnectMenu({
    config: cfg,
    sendWechat: async () => { throw new WechatApiError('expired', { errcode: -2 }); },
    menuCooldownMs: 0,
  });
  assert.equal(rExp.sent, false);
  assert.equal(rExp.reason, 'window_expired');
  assert.equal(rExp.deferred, true);
  assert.equal(loadState().wechat.pending_welcome_menu, true);

  // Disabled -> skipped
  cfg.channels.wechat.sendMenuOnConnect = false;
  saveConfig(cfg);
  const rDis = await trySendConnectMenu({ config: cfg, sendWechat: mockSend, menuCooldownMs: 0 });
  assert.equal(rDis.sent, false);
  assert.equal(rDis.reason, 'disabled');
});
