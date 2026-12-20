import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  buildLaunchdPlist,
  buildSystemdUnit,
  getDaemonStatus,
  startDaemonProcess,
  stopDaemonProcess,
} from '../src/core/daemon-ctl.mjs';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-daemon-test-'));
  process.env.IM_BRIDGE_DATA_DIR = tmpDir;
});

afterEach(async () => {
  await stopDaemonProcess({ waitMs: 1000 });
  delete process.env.IM_BRIDGE_DATA_DIR;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('buildLaunchdPlist and buildSystemdUnit emit valid portable configs', () => {
  const repoRoot = '/opt/im-bridge';
  const dataDir = '/var/lib/im-bridge';

  const plist = buildLaunchdPlist({ repoRoot, dataDir });
  assert.match(plist, /com\.antigravity\.im-bridge/);
  assert.match(plist, /\/opt\/im-bridge\/bin\/run-node\.sh/);
  assert.match(plist, /\/opt\/im-bridge\/src\/daemon\/index\.mjs/);
  assert.match(plist, /IM_BRIDGE_DATA_DIR/);
  assert.match(plist, /\/var\/lib\/im-bridge/);
  assert.doesNotMatch(plist, /\/Users\//);

  const unit = buildSystemdUnit({ repoRoot, dataDir });
  assert.match(unit, /\[Service\]/);
  assert.match(unit, /WorkingDirectory=\/opt\/im-bridge/);
  assert.match(unit, /IM_BRIDGE_DATA_DIR=\/var\/lib\/im-bridge/);
  assert.match(unit, /Restart=always/);
  assert.doesNotMatch(unit, /\/Users\//);
});

test('startDaemonProcess, getDaemonStatus, and stopDaemonProcess manage a detached process', async () => {
  const entry = path.join(tmpDir, 'dummy-daemon.mjs');
  fs.writeFileSync(
    entry,
    "const t = setInterval(() => {}, 1000);\nprocess.on('SIGTERM', () => { clearInterval(t); process.exit(0); });\n",
  );

  const before = getDaemonStatus();
  assert.equal(before.running, false);

  const started = await startDaemonProcess({
    repoRoot: tmpDir,
    entryScript: entry,
    waitMs: 150,
  });
  assert.equal(started.ok, true);
  assert.equal(started.alreadyRunning, false);
  assert.ok(started.pid > 0);

  const running = getDaemonStatus();
  assert.equal(running.running, true);
  assert.equal(running.pid, started.pid);

  const dup = await startDaemonProcess({ repoRoot: tmpDir, entryScript: entry, waitMs: 50 });
  assert.equal(dup.alreadyRunning, true);
  assert.equal(dup.pid, started.pid);

  const stopped = await stopDaemonProcess({ waitMs: 2000 });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.forced, false);

  const after = getDaemonStatus();
  assert.equal(after.running, false);
  assert.equal(after.pid, null);
});
