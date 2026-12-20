import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  buildCodexArgs,
  buildCodexPrompt,
  checkCodexConnection,
  dispatchToCodex,
  parseCodexJsonl,
  resolveCodexWorkspace,
} from '../src/backends/codex.mjs';
import { createDefaultConfig } from '../src/core/config.mjs';

let tmpDir;
let dummyBin;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-codex-test-'));
  dummyBin = path.join(tmpDir, 'mock-codex');
  fs.writeFileSync(dummyBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('buildCodexArgs constructs fresh exec and resume args with sandbox, fullAuto, model, image, and extraArgs', () => {
  const cfg = createDefaultConfig();
  cfg.backends.codex.workspace = tmpDir;
  cfg.backends.codex.model = 'gpt-5-codex';
  cfg.backends.codex.sandbox = 'read-only';
  cfg.backends.codex.skipGitRepoCheck = true;
  cfg.backends.codex.extraArgs = ['--color', 'never'];

  const freshArgs = buildCodexArgs({
    config: cfg,
    session: {},
    prompt: 'Explain repo',
    workspace: tmpDir,
    imagePaths: ['/tmp/shot.png'],
    outputFile: '/tmp/out.txt',
  });
  assert.deepEqual(freshArgs, [
    'exec', '--json',
    '-o', '/tmp/out.txt',
    '--sandbox', 'read-only',
    '--skip-git-repo-check',
    '-C', tmpDir,
    '-m', 'gpt-5-codex',
    '--image', '/tmp/shot.png',
    '--color', 'never',
    '--', 'Explain repo',
  ]);

  cfg.backends.codex.fullAuto = true;
  cfg.backends.codex.skipGitRepoCheck = false;
  const resumeArgs = buildCodexArgs({
    config: cfg,
    session: { codexThreadId: 'thread-123', codexModel: 'o3' },
    prompt: 'Continue',
    workspace: tmpDir,
    imagePaths: [],
    outputFile: '/tmp/out2.txt',
  });
  assert.deepEqual(resumeArgs, [
    'exec', 'resume', '--json',
    '-o', '/tmp/out2.txt',
    '--full-auto',
    '-m', 'o3',
    '--color', 'never',
    'thread-123',
    '--', 'Continue',
  ]);
});

test('parseCodexJsonl extracts thread_id, agent_message string/array, error events, and ignores non-JSON lines', () => {
  const stdout = [
    'some banner line',
    '{not valid json',
    JSON.stringify({ type: 'thread.started', thread_id: 'thr_abc' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'first draft' } }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', content: [{ type: 'text', text: 'line 1' }, { type: 'text', text: 'line 2' }] },
    }),
    JSON.stringify({ type: 'turn.failed', error: { message: 'rate limited' } }),
  ].join('\n');

  const parsed = parseCodexJsonl(stdout);
  assert.equal(parsed.threadId, 'thr_abc');
  assert.equal(parsed.lastMessage, 'line 1\nline 2');
  assert.equal(parsed.errorMessage, 'rate limited');
  assert.equal(parsed.eventCount, 4);
});

test('buildCodexPrompt and resolveCodexWorkspace handle file:// URIs and attachments', () => {
  const cfg = createDefaultConfig();
  cfg.backends.codex.workspace = `file://${tmpDir}`;
  assert.equal(resolveCodexWorkspace(cfg), path.resolve(tmpDir));

  cfg.backends.codex.workspace = path.join(tmpDir, 'missing-dir');
  assert.throws(() => resolveCodexWorkspace(cfg), { code: 'INVALID_WORKSPACE' });

  const prompt = buildCodexPrompt({
    text: '',
    attachments: [{ path: '/tmp/a.png', kind: 'image', fileName: 'a.png', mimeType: 'image/png' }],
  });
  assert.match(prompt, /请查看并处理附带的图片或文件/);
  assert.match(prompt, /\/tmp\/a\.png/);
});

test('dispatchToCodex prefers -o file, falls back to JSONL/raw stdout, retries stale thread, and handles errors', async () => {
  const imgPath = path.join(tmpDir, 'ui.png');
  fs.writeFileSync(imgPath, 'png-bytes');

  const cfg = createDefaultConfig();
  cfg.backends.codex.bin = dummyBin;
  cfg.backends.codex.workspace = tmpDir;

  // 1. -o output file priority + image attachment forwarding
  const calls1 = [];
  const r1 = await dispatchToCodex({
    config: cfg,
    session: {},
    msg: { text: 'Inspect UI', attachments: [{ path: imgPath, kind: 'image', fileName: 'ui.png' }] },
    runner: async (req) => {
      calls1.push(req);
      const outIdx = req.args.indexOf('-o');
      fs.writeFileSync(req.args[outIdx + 1], 'From output file');
      return {
        exitCode: 0,
        stdout: [
          JSON.stringify({ type: 'thread.started', thread_id: 'thr_1' }),
          JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'From jsonl' } }),
        ].join('\n'),
        stderr: '',
      };
    },
  });
  assert.equal(r1.replyText, 'From output file');
  assert.equal(r1.threadId, 'thr_1');
  assert.equal(r1.resumed, false);
  assert.ok(calls1[0].args.includes('--image'));
  assert.ok(calls1[0].args.includes(imgPath));

  // 2. JSONL fallback when -o file not written
  const r2 = await dispatchToCodex({
    config: cfg,
    session: { codexThreadId: 'thr_1' },
    msg: { text: 'Follow up' },
    runner: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'JSONL reply' } }),
      stderr: '',
    }),
  });
  assert.equal(r2.replyText, 'JSONL reply');
  assert.equal(r2.threadId, 'thr_1');
  assert.equal(r2.resumed, true);

  // 3. Raw stdout fallback when non-JSON output returned
  const rRaw = await dispatchToCodex({
    config: cfg,
    session: {},
    msg: { text: 'Plain' },
    runner: async () => ({ exitCode: 0, stdout: 'plain response text', stderr: '' }),
  });
  assert.equal(rRaw.replyText, 'plain response text');

  // 4. Stale thread auto-recovery retries as fresh exec
  let attempt = 0;
  const rRetry = await dispatchToCodex({
    config: cfg,
    session: { codexThreadId: 'thr_expired' },
    msg: { text: 'Hello again' },
    runner: async ({ args }) => {
      attempt += 1;
      if (attempt === 1) {
        assert.equal(args[1], 'resume');
        return { exitCode: 1, stdout: '', stderr: 'Error: thread not found' };
      }
      assert.notEqual(args[1], 'resume');
      return {
        exitCode: 0,
        stdout: [
          JSON.stringify({ type: 'thread.started', thread_id: 'thr_new' }),
          JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Recovered!' } }),
        ].join('\n'),
        stderr: '',
      };
    },
  });
  assert.equal(attempt, 2);
  assert.equal(rRetry.resumed, false);
  assert.equal(rRetry.threadId, 'thr_new');
  assert.equal(rRetry.replyText, 'Recovered!');

  // 5. Missing binary throws CODEX_NOT_FOUND
  const missingCfg = createDefaultConfig();
  missingCfg.backends.codex.bin = path.join(tmpDir, 'does-not-exist');
  await assert.rejects(
    () => dispatchToCodex({ config: missingCfg, session: {}, msg: { text: 'hi' } }),
    { code: 'CODEX_NOT_FOUND' },
  );

  // 6. Non-zero exit throws CODEX_EXIT_ERROR
  await assert.rejects(
    () => dispatchToCodex({
      config: cfg,
      session: {},
      msg: { text: 'boom' },
      runner: async () => ({ exitCode: 2, stdout: '', stderr: 'fatal failure' }),
    }),
    { code: 'CODEX_EXIT_ERROR', exitCode: 2 },
  );
});

test('checkCodexConnection reports version on success and error when missing', async () => {
  const cfg = createDefaultConfig();
  cfg.backends.codex.bin = dummyBin;
  cfg.backends.codex.workspace = tmpDir;

  const ok = await checkCodexConnection({
    config: cfg,
    runner: async () => ({ exitCode: 0, stdout: 'codex-cli 0.50.0\n', stderr: '' }),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.version, 'codex-cli 0.50.0');
  assert.equal(ok.bin, path.resolve(dummyBin));

  const missingCfg = createDefaultConfig();
  missingCfg.backends.codex.bin = path.join(tmpDir, 'missing');
  const bad = await checkCodexConnection({ config: missingCfg });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /not found/i);
});
