import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_PATH = path.resolve(__dirname, '../src/mcp/server.mjs');

test('MCP server handles initialize, tools/list, and tools/call over stdio', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-mcp-'));
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, IM_BRIDGE_DATA_DIR: tmpDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });

  function rpc(id, method, params) {
    return new Promise((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  try {
    const init = await rpc(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0.1.0' } });
    assert.equal(init.result.serverInfo.name, 'im-bridge');
    assert.equal(init.result.serverInfo.version, '1.1.0');

    const tools = await rpc(2, 'tools/list', {});
    const names = tools.result.tools.map((t) => t.name);
    assert.deepEqual(names, [
      'im_bridge_send_message',
      'im_bridge_list_sessions',
      'im_bridge_status',
      'im_bridge_manage_allowlist',
    ]);

    const add = await rpc(3, 'tools/call', {
      name: 'im_bridge_manage_allowlist',
      arguments: { action: 'add', identifier: 'owner@im.wechat' },
    });
    const addBody = JSON.parse(add.result.content[0].text);
    assert.equal(addBody.added, true);
    assert.deepEqual(addBody.allowlist, ['owner@im.wechat']);

    const status = await rpc(4, 'tools/call', { name: 'im_bridge_status', arguments: {} });
    const statusBody = JSON.parse(status.result.content[0].text);
    assert.deepEqual(statusBody.config.channels.wechat.allowlist, ['owner@im.wechat']);

    const sessions = await rpc(5, 'tools/call', { name: 'im_bridge_list_sessions', arguments: {} });
    const sessionsBody = JSON.parse(sessions.result.content[0].text);
    assert.equal(sessionsBody.count, 0);
  } finally {
    child.stdin.end();
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
