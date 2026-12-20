import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCodexBin } from '../core/config.mjs';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const STALE_THREAD_PATTERN = /not found|no such|unknown (session|thread)|could not find/i;
const MAX_ERROR_LEN = 400;

export class CodexBackendError extends Error {
  constructor(message, { code = 'CODEX_ERROR', exitCode = null, stderr = '' } = {}) {
    super(message);
    this.name = 'CodexBackendError';
    this.code = code;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

function expandWorkspacePath(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  if (value.startsWith('file://')) {
    try {
      value = fileURLToPath(value);
    } catch {
      value = value.replace(/^file:\/\//, '');
    }
  }
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

export function resolveCodexWorkspace(config) {
  const configured = expandWorkspacePath(
    config?.backends?.codex?.workspace
    || config?.defaultWorkspace
    || process.env.IM_BRIDGE_DEFAULT_WORKSPACE
    || '',
  );
  if (!configured) {
    return path.resolve(process.cwd());
  }
  const resolved = path.resolve(configured);
  let existsDir = false;
  try {
    existsDir = fs.statSync(resolved).isDirectory();
  } catch {
    existsDir = false;
  }
  if (!existsDir) {
    throw new CodexBackendError(`Configured Codex workspace does not exist: ${resolved}`, {
      code: 'INVALID_WORKSPACE',
    });
  }
  return resolved;
}

export function buildCodexPrompt(msg) {
  const body = String(msg?.text ?? '').trim();
  const attachments = Array.isArray(msg?.attachments) ? msg.attachments : [];
  const hasAttachments = attachments.length > 0;

  if (!body && !hasAttachments) {
    return '请回复。';
  }

  const lines = [];
  lines.push(body || '请查看并处理附带的图片或文件。');

  if (hasAttachments) {
    lines.push('');
    lines.push('[Attachments saved locally:');
    for (const att of attachments) {
      const details = [`kind=${att?.kind || 'file'}`];
      if (att?.fileName) details.push(`name=${att.fileName}`);
      if (att?.mimeType) details.push(`mime=${att.mimeType}`);
      lines.push(`- ${att?.path || ''} (${details.join(', ')})`);
    }
    lines.push(']');
  }

  return lines.join('\n');
}

export function collectImageAttachments(attachments) {
  const result = [];
  for (const att of Array.isArray(attachments) ? attachments : []) {
    const filePath = String(att?.path || '').trim();
    if (!filePath || !fs.existsSync(filePath)) continue;
    const ext = path.extname(filePath).toLowerCase();
    if (att?.kind === 'image' || IMAGE_EXTENSIONS.has(ext)) {
      result.push(filePath);
    }
  }
  return result;
}

export function buildCodexArgs({
  config,
  session = null,
  prompt,
  workspace = '',
  imagePaths = [],
  outputFile = '',
}) {
  const codexCfg = config?.backends?.codex || {};
  const model = (session?.codexModel || codexCfg.model || '').trim();
  const sandbox = codexCfg.sandbox || 'workspace-write';
  const fullAuto = Boolean(codexCfg.fullAuto);
  const skipGitRepoCheck = codexCfg.skipGitRepoCheck !== false;
  const extraArgs = Array.isArray(codexCfg.extraArgs)
    ? codexCfg.extraArgs.map((v) => String(v ?? '').trim()).filter(Boolean)
    : [];
  const threadId = String(session?.codexThreadId || '').trim();

  const args = threadId ? ['exec', 'resume', '--json'] : ['exec', '--json'];
  if (outputFile) {
    args.push('-o', outputFile);
  }
  if (fullAuto) {
    args.push('--full-auto');
  } else {
    args.push('--sandbox', sandbox);
  }
  if (skipGitRepoCheck) {
    args.push('--skip-git-repo-check');
  }
  if (!threadId && workspace) {
    args.push('-C', workspace);
  }
  if (model) {
    args.push('-m', model);
  }
  for (const img of imagePaths) {
    args.push('--image', img);
  }
  args.push(...extraArgs);
  if (threadId) {
    args.push(threadId);
  }
  args.push('--', prompt);
  return args;
}

function extractItemText(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.text === 'string' && item.text.trim()) {
    return item.text.trim();
  }
  if (Array.isArray(item.content)) {
    const parts = [];
    for (const block of item.content) {
      if (typeof block === 'string' && block.trim()) {
        parts.push(block.trim());
      } else if (block && typeof block === 'object' && typeof block.text === 'string' && block.text.trim()) {
        parts.push(block.text.trim());
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

function extractErrorText(evt) {
  if (!evt || typeof evt !== 'object') return '';
  if (typeof evt.message === 'string' && evt.message.trim()) return evt.message.trim();
  if (typeof evt.error === 'string' && evt.error.trim()) return evt.error.trim();
  if (evt.error && typeof evt.error === 'object' && typeof evt.error.message === 'string') {
    return evt.error.message.trim();
  }
  return '';
}

export function parseCodexJsonl(stdoutText) {
  let threadId = '';
  let lastMessage = '';
  let errorMessage = '';
  let eventCount = 0;

  for (const rawLine of String(stdoutText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }
    if (!evt || typeof evt !== 'object') continue;
    eventCount += 1;

    if (evt.type === 'thread.started' && typeof evt.thread_id === 'string' && evt.thread_id.trim()) {
      threadId = evt.thread_id.trim();
    } else if (!threadId) {
      const fallbackId = evt.thread_id || evt.session_id;
      if (typeof fallbackId === 'string' && fallbackId.trim()) {
        threadId = fallbackId.trim();
      }
    }

    if (evt.type === 'item.completed' && evt.item?.type === 'agent_message') {
      const text = extractItemText(evt.item);
      if (text) lastMessage = text;
    } else if (evt.type === 'agent_message') {
      const text = extractItemText(evt) || extractItemText(evt.item);
      if (text) lastMessage = text;
    } else if (evt.type === 'message' && evt.role === 'assistant') {
      const text = extractItemText(evt);
      if (text) lastMessage = text;
    }

    if (evt.type === 'error' || evt.type === 'turn.failed') {
      const err = extractErrorText(evt);
      if (err) errorMessage = err;
    }
  }

  return { threadId, lastMessage, errorMessage, eventCount };
}

function truncateText(text, maxLen = MAX_ERROR_LEN) {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…`;
}

export function runCodexCommand({ bin, args, cwd, timeoutMs = 300000, env = process.env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: cwd || undefined,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let killTimer = null;

    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          try {
            child.kill('SIGTERM');
          } catch {
            // Ignore.
          }
          killTimer = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // Ignore.
            }
          }, 5000);
          killTimer.unref?.();
        }, timeoutMs)
      : null;

    const cleanupTimers = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
    };

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      reject(new CodexBackendError(`Failed to spawn Codex CLI: ${err?.message || String(err)}`, {
        code: 'SPAWN_ERROR',
      }));
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      if (timedOut) {
        reject(new CodexBackendError(`Codex execution timed out after ${timeoutMs}ms`, {
          code: 'TIMEOUT',
          exitCode: code,
          stderr,
        }));
        return;
      }
      resolve({
        exitCode: typeof code === 'number' ? code : (signal ? 1 : 0),
        stdout,
        stderr,
      });
    });
  });
}

function readOutputFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

export async function dispatchToCodex({ config, session = null, msg, runner = runCodexCommand }) {
  const bin = resolveCodexBin(config);
  if (!bin) {
    throw new CodexBackendError(
      'Codex CLI not found. Install Codex CLI or set backends.codex.bin via `set-codex --bin <path>`.',
      { code: 'CODEX_NOT_FOUND' },
    );
  }

  const workspace = resolveCodexWorkspace(config);
  const prompt = buildCodexPrompt(msg);
  const imagePaths = collectImageAttachments(msg?.attachments);
  const codexCfg = config?.backends?.codex || {};
  const model = (session?.codexModel || codexCfg.model || '').trim();
  const timeoutMs = Number(codexCfg.timeoutMs) > 0 ? Number(codexCfg.timeoutMs) : 300000;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-codex-'));
  const outputFile = path.join(tmpDir, 'last-message.txt');

  let effectiveSession = session || {};
  let resumed = Boolean(String(effectiveSession.codexThreadId || '').trim());

  try {
    const runOnce = async (targetSession) => {
      try {
        fs.rmSync(outputFile, { force: true });
      } catch {
        // Ignore.
      }
      const args = buildCodexArgs({
        config,
        session: targetSession,
        prompt,
        workspace,
        imagePaths,
        outputFile,
      });
      const res = await runner({ bin, args, cwd: workspace, timeoutMs });
      const parsed = parseCodexJsonl(res?.stdout || '');
      return { res, parsed };
    };

    let { res, parsed } = await runOnce(effectiveSession);

    if (
      res.exitCode !== 0
      && resumed
      && STALE_THREAD_PATTERN.test(`${res.stderr || ''}\n${parsed.errorMessage || ''}`)
    ) {
      effectiveSession = { ...effectiveSession, codexThreadId: '' };
      resumed = false;
      ({ res, parsed } = await runOnce(effectiveSession));
    }

    if (res.exitCode !== 0) {
      const detail = truncateText(parsed.errorMessage || res.stderr || res.stdout || `exit code ${res.exitCode}`);
      throw new CodexBackendError(`Codex exited with code ${res.exitCode}: ${detail}`, {
        code: 'CODEX_EXIT_ERROR',
        exitCode: res.exitCode,
        stderr: res.stderr || '',
      });
    }

    const fromFile = readOutputFile(outputFile);
    let replyText = '';
    if (fromFile) {
      replyText = fromFile;
    } else if (parsed.lastMessage) {
      replyText = parsed.lastMessage;
    } else if (parsed.eventCount === 0 && String(res.stdout || '').trim()) {
      replyText = String(res.stdout).trim();
    } else {
      replyText = '（Codex 已完成执行，但未返回文本内容）';
    }

    return {
      replyText,
      threadId: parsed.threadId || effectiveSession.codexThreadId || '',
      model,
      workspace,
      resumed,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
}

export async function checkCodexConnection({ config, runner = runCodexCommand } = {}) {
  const codexCfg = config?.backends?.codex || {};
  const bin = resolveCodexBin(config);
  const model = (codexCfg.model || '').trim();
  const sandbox = codexCfg.sandbox || 'workspace-write';
  const fullAuto = Boolean(codexCfg.fullAuto);

  if (!bin) {
    return {
      ok: false,
      bin: '',
      version: '',
      workspace: codexCfg.workspace || '',
      model,
      sandbox,
      fullAuto,
      error: 'Codex CLI not found in PATH',
    };
  }

  let workspace = '';
  try {
    workspace = codexCfg.workspace ? resolveCodexWorkspace(config) : '';
  } catch (err) {
    return {
      ok: false,
      bin,
      version: '',
      workspace: codexCfg.workspace || '',
      model,
      sandbox,
      fullAuto,
      error: err?.message || String(err),
    };
  }

  try {
    const res = await runner({ bin, args: ['--version'], cwd: workspace || undefined, timeoutMs: 10000 });
    const version = String(res?.stdout || res?.stderr || '').trim().split(/\r?\n/)[0] || '';
    if (res.exitCode !== 0) {
      return {
        ok: false,
        bin,
        version,
        workspace,
        model,
        sandbox,
        fullAuto,
        error: truncateText(res?.stderr || res?.stdout || `exit code ${res.exitCode}`),
      };
    }
    return {
      ok: true,
      bin,
      version,
      workspace,
      model,
      sandbox,
      fullAuto,
      error: '',
    };
  } catch (err) {
    return {
      ok: false,
      bin,
      version: '',
      workspace,
      model,
      sandbox,
      fullAuto,
      error: err?.message || String(err),
    };
  }
}
