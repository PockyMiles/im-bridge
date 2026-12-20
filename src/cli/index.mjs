#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addAllowlistEntry,
  getConfigPath,
  getDataDir,
  getLogPath,
  loadConfig,
  redactConfig,
  removeAllowlistEntry,
  resolveCodexBin,
  saveConfig,
} from '../core/config.mjs';
import { findLatestSessionForTarget, listSessions, loadState } from '../core/state.mjs';
import { createWechatSender } from '../channels/wechat/adapter.mjs';
import { loginWechat } from '../channels/wechat/login.mjs';
import { checkCodexConnection } from '../backends/codex.mjs';
import { checkOpenAiConnection } from '../backends/openai.mjs';
import {
  getDaemonStatus,
  getDaemonStdoutPath,
  installDaemonService,
  startDaemonProcess,
  stopDaemonProcess,
  tailFile,
  uninstallDaemonService,
} from '../core/daemon-ctl.mjs';
import { buildConnectMenu } from '../core/menu.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

function printJson(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

function usage() {
  process.stdout.write(`Usage: im-bridge <command> [args]

Commands:
  status                                  Show config (redacted), WeChat auth, and sessions
  login-wechat                            Start WeChat iLink QR code login flow
  enable                                  Enable WeChat channel in config.json
  disable                                 Disable WeChat channel in config.json
  allowlist <list|add|remove> [id]        Manage default-deny WeChat sender allowlist
  test-send <target> <text> [--file <p>]  Send a test WeChat message (and optional file/image)
  set-codex [--bin <path>] [--workspace <dir>] [--model <model>] [--sandbox read-only|workspace-write|danger-full-access] [--full-auto on|off] [--skip-git-check on|off] [--timeout-ms <ms>] [--default]
                                          Configure local Codex CLI backend
  check-codex                             Check local Codex CLI availability and workspace
  set-openai [--api-key <key>] [--base-url <url>] [--model <model>] [--mode auto|chat|responses] [--search on|off] [--default]
                                          Configure OpenAI / OpenAI-compatible API backend
  check-openai                            Test OpenAI API connectivity and model response
  backend [antigravity|codex|openai]      Show or set the default backend
  daemon <start|stop|restart|status|logs|install-service|uninstall-service>
                                          Manage standalone background daemon (no Antigravity required)
  menu [show|on|off]                      Preview connect menu or toggle auto-popup on connect
  install [--copy]                        Install plugin into ~/.gemini/config/plugins/im-bridge
  install-codex [--copy] [--workspace <dir>] [--model <model>] [--no-mcp] [--no-skill] [--default]
                                          Configure MCP server, Skill, and optional defaults for Codex CLI
`);
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'test') continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(srcPath);
      fs.symlinkSync(target, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
      const st = fs.statSync(srcPath);
      fs.chmodSync(destPath, st.mode);
    }
  }
}

async function cmdInstall(args) {
  const useCopy = args.includes('--copy');
  const pluginsRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins');
  const destDir = path.join(pluginsRoot, 'im-bridge');
  fs.mkdirSync(pluginsRoot, { recursive: true });

  if (fs.existsSync(destDir) || (() => {
    try { fs.lstatSync(destDir); return true; } catch { return false; }
  })()) {
    fs.rmSync(destDir, { recursive: true, force: true });
  }

  if (useCopy) {
    copyDirRecursive(REPO_ROOT, destDir);
  } else {
    fs.symlinkSync(REPO_ROOT, destDir, 'dir');
  }

  printJson({
    ok: true,
    mode: useCopy ? 'copy' : 'symlink',
    source: REPO_ROOT,
    installedAt: destDir,
  });
}

function parseBoolToggle(value, flagName) {
  const val = String(value ?? '').trim().toLowerCase();
  if (val === 'on' || val === 'true') return true;
  if (val === 'off' || val === 'false') return false;
  throw new Error(`${flagName} must be "on" or "off"`);
}

function buildCodexSkillContent(repoRoot) {
  const srcPath = path.join(repoRoot, 'skills', 'im-bridge', 'SKILL.md');
  const raw = fs.readFileSync(srcPath, 'utf8');
  return raw.replace(
    /IM_BRIDGE_ROOT="\$\{IM_BRIDGE_HOME:-[^}]*\}"/,
    `IM_BRIDGE_ROOT="\${IM_BRIDGE_HOME:-${repoRoot}}"`,
  );
}

async function cmdInstallCodex(args) {
  const useCopy = args.includes('--copy');
  const noMcp = args.includes('--no-mcp');
  const noSkill = args.includes('--no-skill');
  const setDefault = args.includes('--default');

  let workspace = '';
  let model = '';
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    const next = args[i + 1];
    if (flag === '--workspace' && next !== undefined) {
      workspace = path.resolve(next.trim());
      i += 1;
    } else if (flag === '--model' && next !== undefined) {
      model = next.trim();
      i += 1;
    } else if (flag === '--copy' || flag === '--no-mcp' || flag === '--no-skill' || flag === '--default') {
      // Handled above.
    } else {
      throw new Error(`Unknown or incomplete option for install-codex: ${flag}`);
    }
  }

  let cfg = loadConfig();
  let configUpdated = false;
  if (workspace) {
    cfg.backends.codex.workspace = workspace;
    configUpdated = true;
  }
  if (model) {
    cfg.backends.codex.model = model;
    configUpdated = true;
  }
  if (setDefault) {
    cfg.defaultBackend = 'codex';
    configUpdated = true;
  }
  if (configUpdated) {
    cfg = saveConfig(cfg);
  }

  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  let skillResult = { installed: false, skipped: noSkill };
  if (!noSkill) {
    const skillDestDir = path.join(codexHome, 'skills', 'im-bridge');
    const skillDestFile = path.join(skillDestDir, 'SKILL.md');
    if (useCopy) {
      fs.mkdirSync(skillDestDir, { recursive: true });
      fs.writeFileSync(skillDestFile, buildCodexSkillContent(REPO_ROOT), 'utf8');
      skillResult = { installed: true, mode: 'copy', path: skillDestFile };
    } else {
      fs.mkdirSync(path.dirname(skillDestDir), { recursive: true });
      try {
        fs.lstatSync(skillDestDir);
        fs.rmSync(skillDestDir, { recursive: true, force: true });
      } catch {
        // Not present yet.
      }
      fs.symlinkSync(path.join(REPO_ROOT, 'skills', 'im-bridge'), skillDestDir, 'dir');
      skillResult = { installed: true, mode: 'symlink', path: skillDestFile };
    }
  }

  const launcher = path.join(REPO_ROOT, 'bin', 'run-node.sh');
  const mcpEntry = path.join(REPO_ROOT, 'src', 'mcp', 'server.mjs');
  const manualCommand = `codex mcp add im-bridge -- /bin/sh ${launcher} ${mcpEntry}`;
  const manualToml = [
    '[mcp_servers.im-bridge]',
    'command = "/bin/sh"',
    `args = ["${launcher}", "${mcpEntry}"]`,
  ].join('\n');

  const codexBin = resolveCodexBin(cfg);
  let mcpResult = { registered: false, skipped: noMcp, codexBin: codexBin || null };
  if (!noMcp && codexBin) {
    try {
      execFileSync(codexBin, ['mcp', 'add', 'im-bridge', '--', '/bin/sh', launcher, mcpEntry], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      mcpResult = { registered: true, skipped: false, codexBin };
    } catch (err) {
      mcpResult = {
        registered: false,
        skipped: false,
        codexBin,
        error: err?.stderr?.toString().trim() || err?.message || String(err),
        manualCommand,
        manualToml,
      };
    }
  } else if (!noMcp && !codexBin) {
    mcpResult = {
      registered: false,
      skipped: false,
      codexBin: null,
      reason: 'Codex CLI not found in PATH',
      manualCommand,
      manualToml,
    };
  }

  printJson({
    ok: true,
    repoRoot: REPO_ROOT,
    configUpdated,
    config: configUpdated ? redactConfig(cfg).backends.codex : undefined,
    skill: skillResult,
    mcp: mcpResult,
    nextSteps: [
      `Run: /bin/sh ${launcher} ${path.join(REPO_ROOT, 'src', 'cli', 'index.mjs')} login-wechat`,
      `Run: /bin/sh ${launcher} ${path.join(REPO_ROOT, 'src', 'cli', 'index.mjs')} daemon start`,
    ],
  });
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '-h' || command === '--help' || command === 'help') {
    usage();
    return;
  }

  switch (command) {
    case 'status': {
      const cfg = redactConfig(loadConfig());
      const state = loadState();
      const sessions = listSessions();
      printJson({
        dataDir: getDataDir(),
        configPath: getConfigPath(),
        config: cfg,
        wechat: state.wechat,
        sessions,
      });
      break;
    }

    case 'login-wechat': {
      const res = await loginWechat();
      printJson(res);
      break;
    }

    case 'enable':
    case 'disable': {
      if (args[0] && args[0] !== 'wechat') {
        throw new Error(`Only WeChat channel is supported (usage: im-bridge ${command} [wechat])`);
      }
      const cfg = loadConfig();
      cfg.channels.wechat.enabled = command === 'enable';
      saveConfig(cfg);
      printJson({ ok: true, enabled: cfg.channels.wechat.enabled });
      break;
    }

    case 'allowlist': {
      const action = args[0];
      const identifier = args[1] === 'wechat' ? args[2] : args[1];
      if (action === 'list') {
        printJson({ allowlist: loadConfig().channels.wechat.allowlist });
      } else if (action === 'add') {
        if (!identifier) throw new Error('Missing identifier');
        printJson(addAllowlistEntry(identifier));
      } else if (action === 'remove') {
        if (!identifier) throw new Error('Missing identifier');
        printJson(removeAllowlistEntry(identifier));
      } else {
        throw new Error('Usage: im-bridge allowlist <list|add|remove> [identifier]');
      }
      break;
    }

    case 'test-send': {
      const rest = args[0] === 'wechat' ? args.slice(1) : args;
      const target = rest[0];
      let filePath = '';
      const textParts = [];
      for (let i = 1; i < rest.length; i += 1) {
        if (rest[i] === '--file' && rest[i + 1]) {
          filePath = path.resolve(rest[i + 1]);
          i += 1;
        } else {
          textParts.push(rest[i]);
        }
      }
      const text = textParts.join(' ');
      if (!target || (!text && !filePath)) {
        throw new Error('Usage: im-bridge test-send <target> <text> [--file <path>]');
      }
      const latest = findLatestSessionForTarget(target);
      const send = createWechatSender();
      await send({ target, sessionKey: `wechat:${target}`, text, filePath, contextToken: latest?.contextToken || '' });
      printJson({ ok: true, target, text, filePath: filePath || null });
      break;
    }

    case 'set-codex': {
      const cfg = loadConfig();
      let setDefault = false;
      for (let i = 0; i < args.length; i += 1) {
        const flag = args[i];
        const next = args[i + 1];
        if (flag === '--bin' && next !== undefined) {
          cfg.backends.codex.bin = next.trim();
          i += 1;
        } else if (flag === '--workspace' && next !== undefined) {
          cfg.backends.codex.workspace = next.trim();
          i += 1;
        } else if (flag === '--model' && next !== undefined) {
          cfg.backends.codex.model = next.trim();
          i += 1;
        } else if (flag === '--sandbox' && next !== undefined) {
          const sandbox = next.trim().toLowerCase();
          if (sandbox !== 'read-only' && sandbox !== 'workspace-write' && sandbox !== 'danger-full-access') {
            throw new Error('--sandbox must be "read-only", "workspace-write", or "danger-full-access"');
          }
          cfg.backends.codex.sandbox = sandbox;
          i += 1;
        } else if (flag === '--full-auto' && next !== undefined) {
          cfg.backends.codex.fullAuto = parseBoolToggle(next, '--full-auto');
          i += 1;
        } else if (flag === '--skip-git-check' && next !== undefined) {
          cfg.backends.codex.skipGitRepoCheck = parseBoolToggle(next, '--skip-git-check');
          i += 1;
        } else if (flag === '--timeout-ms' && next !== undefined) {
          const ms = Number(next);
          if (!Number.isFinite(ms) || ms < 5000) {
            throw new Error('--timeout-ms must be a number >= 5000');
          }
          cfg.backends.codex.timeoutMs = Math.floor(ms);
          i += 1;
        } else if (flag === '--default') {
          setDefault = true;
        } else {
          throw new Error(`Unknown or incomplete option for set-codex: ${flag}`);
        }
      }
      if (setDefault) {
        cfg.defaultBackend = 'codex';
      }
      const saved = saveConfig(cfg);
      printJson({ ok: true, config: redactConfig(saved) });
      break;
    }

    case 'check-codex': {
      const cfg = loadConfig();
      const res = await checkCodexConnection({ config: cfg });
      printJson(res);
      if (!res.ok) process.exitCode = 1;
      break;
    }

    case 'set-openai': {
      const cfg = loadConfig();
      let setDefault = false;
      for (let i = 0; i < args.length; i += 1) {
        const flag = args[i];
        const next = args[i + 1];
        if (flag === '--api-key' && next !== undefined) {
          cfg.backends.openai.apiKey = next.trim();
          i += 1;
        } else if (flag === '--base-url' && next !== undefined) {
          cfg.backends.openai.baseUrl = next.trim();
          i += 1;
        } else if (flag === '--model' && next !== undefined) {
          cfg.backends.openai.model = next.trim();
          i += 1;
        } else if (flag === '--mode' && next !== undefined) {
          const mode = next.trim().toLowerCase();
          if (mode !== 'auto' && mode !== 'chat' && mode !== 'responses') {
            throw new Error('--mode must be "auto", "chat", or "responses"');
          }
          cfg.backends.openai.apiMode = mode;
          i += 1;
        } else if (flag === '--search' && next !== undefined) {
          const val = next.trim().toLowerCase();
          if (val !== 'on' && val !== 'off' && val !== 'true' && val !== 'false') {
            throw new Error('--search must be "on" or "off"');
          }
          cfg.backends.openai.webSearch = val === 'on' || val === 'true';
          i += 1;
        } else if (flag === '--default') {
          setDefault = true;
        } else {
          throw new Error(`Unknown or incomplete option for set-openai: ${flag}`);
        }
      }
      if (setDefault) {
        cfg.defaultBackend = 'openai';
      }
      const saved = saveConfig(cfg);
      printJson({ ok: true, config: redactConfig(saved) });
      break;
    }

    case 'check-openai': {
      const cfg = loadConfig();
      const res = await checkOpenAiConnection({ config: cfg });
      printJson(res);
      if (!res.ok) process.exitCode = 1;
      break;
    }

    case 'backend': {
      const requested = args[0]?.trim().toLowerCase();
      const cfg = loadConfig();
      if (!requested) {
        const redacted = redactConfig(cfg);
        printJson({
          defaultBackend: redacted.defaultBackend,
          codex: redacted.backends.codex,
          openai: redacted.backends.openai,
        });
        break;
      }
      if (requested !== 'antigravity' && requested !== 'codex' && requested !== 'openai') {
        throw new Error('Usage: im-bridge backend [antigravity|codex|openai]');
      }
      cfg.defaultBackend = requested;
      const saved = saveConfig(cfg);
      printJson({ ok: true, defaultBackend: saved.defaultBackend });
      break;
    }

    case 'daemon': {
      const sub = (args[0] || 'status').trim().toLowerCase();
      if (sub === 'status') {
        printJson(getDaemonStatus());
        break;
      }
      if (sub === 'start') {
        printJson(await startDaemonProcess({ repoRoot: REPO_ROOT }));
        break;
      }
      if (sub === 'stop') {
        printJson(await stopDaemonProcess());
        break;
      }
      if (sub === 'restart') {
        const stopped = await stopDaemonProcess();
        const started = await startDaemonProcess({ repoRoot: REPO_ROOT });
        printJson({ ok: true, stopped, started });
        break;
      }
      if (sub === 'logs') {
        const lineCount = Number.parseInt(args[1] || '50', 10) || 50;
        const stdoutTail = tailFile(getDaemonStdoutPath(), lineCount);
        const bridgeTail = tailFile(getLogPath(), lineCount);
        printJson({
          daemonStdoutLog: getDaemonStdoutPath(),
          bridgeLog: getLogPath(),
          stdoutLines: stdoutTail ? stdoutTail.split('\n') : [],
          bridgeLines: bridgeTail ? bridgeTail.split('\n') : [],
        });
        break;
      }
      if (sub === 'install-service') {
        printJson(installDaemonService({ repoRoot: REPO_ROOT }));
        break;
      }
      if (sub === 'uninstall-service') {
        printJson(uninstallDaemonService());
        break;
      }
      throw new Error('Usage: im-bridge daemon <start|stop|restart|status|logs|install-service|uninstall-service>');
    }

    case 'menu': {
      const sub = (args[0] || 'show').trim().toLowerCase();
      const cfg = loadConfig();
      if (sub === 'show') {
        process.stdout.write(`${buildConnectMenu({ config: cfg, connected: true })}\n`);
        break;
      }
      if (sub === 'on' || sub === 'off') {
        cfg.channels.wechat.sendMenuOnConnect = sub === 'on';
        const saved = saveConfig(cfg);
        printJson({ ok: true, sendMenuOnConnect: saved.channels.wechat.sendMenuOnConnect });
        break;
      }
      throw new Error('Usage: im-bridge menu [show|on|off]');
    }

    case 'install': {
      await cmdInstall(args);
      break;
    }

    case 'install-codex': {
      await cmdInstallCodex(args);
      break;
    }

    default:
      usage();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err?.message || err}\n`);
  process.exit(1);
});
