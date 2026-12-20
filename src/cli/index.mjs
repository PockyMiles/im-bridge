#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addAllowlistEntry,
  getConfigPath,
  getDataDir,
  loadConfig,
  redactConfig,
  removeAllowlistEntry,
  saveConfig,
} from '../core/config.mjs';
import { findLatestSessionForTarget, listSessions, loadState } from '../core/state.mjs';
import { checkDbAccess } from '../channels/imessage/db.mjs';
import { checkAutomationAccess } from '../channels/imessage/sender.mjs';
import { createIMessageSender } from '../channels/imessage/adapter.mjs';
import { createWechatSender } from '../channels/wechat/adapter.mjs';
import { loginWechat } from '../channels/wechat/login.mjs';
import { checkGeminiConnection } from '../backends/gemini.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

function printJson(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

function usage() {
  process.stdout.write(`Usage: im-bridge <command> [args]

Commands:
  status                                     Show config (redacted), auth, iMessage DB access, and sessions
  login-wechat                               Start WeChat iLink QR code login flow
  check-imessage                             Check macOS chat.db Full Disk Access & Messages.app Automation
  enable <wechat|imessage>                   Enable channel in config.json
  disable <wechat|imessage>                  Disable channel in config.json
  allowlist <list|add|remove> <channel> [id] Manage default-deny sender allowlist
  test-send <channel> <target> <text> [--file <path>]
                                             Send a test message (and optional file/image)
  set-gemini [--api-key <key>] [--model <model>] [--search on|off] [--base-url <url>] [--default]
                                             Configure direct Gemini API backend
  check-gemini                               Test Gemini API key and model connectivity
  backend [antigravity|gemini]               Show or set the default backend
  install [--copy]                           Install plugin into ~/.gemini/config/plugins/im-bridge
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
      const dbAccess = checkDbAccess();
      const sessions = listSessions();
      printJson({
        dataDir: getDataDir(),
        configPath: getConfigPath(),
        config: cfg,
        wechat: state.wechat,
        imessage: {
          last_rowid: state.imessage.last_rowid,
          last_poll_at: state.imessage.last_poll_at,
          last_error: state.imessage.last_error,
          dbAccess,
        },
        sessions,
      });
      break;
    }

    case 'login-wechat': {
      const res = await loginWechat();
      printJson(res);
      break;
    }

    case 'check-imessage': {
      const dbAccess = checkDbAccess();
      const automation = await checkAutomationAccess();
      printJson({
        ok: dbAccess.ok && automation.ok,
        dbAccess,
        automation,
        guidance: !dbAccess.ok
          ? '请在「系统设置 -> 隐私与安全性 -> 完全磁盘访问权限」中授予终端/Antigravity 访问权限。'
          : !automation.ok
            ? '请在「系统设置 -> 隐私与安全性 -> 自动化」中允许控制「信息」(Messages.app)。'
            : 'iMessage 读写权限均已就绪。',
      });
      if (!dbAccess.ok || !automation.ok) process.exitCode = 1;
      break;
    }

    case 'enable':
    case 'disable': {
      const ch = args[0];
      if (ch !== 'wechat' && ch !== 'imessage') {
        throw new Error(`Usage: im-bridge ${command} <wechat|imessage>`);
      }
      const cfg = loadConfig();
      cfg.channels[ch].enabled = command === 'enable';
      saveConfig(cfg);
      printJson({ ok: true, channel: ch, enabled: cfg.channels[ch].enabled });
      break;
    }

    case 'allowlist': {
      const [action, channel, identifier] = args;
      if (channel !== 'wechat' && channel !== 'imessage') {
        throw new Error('Usage: im-bridge allowlist <list|add|remove> <wechat|imessage> [identifier]');
      }
      if (action === 'list') {
        printJson({ channel, allowlist: loadConfig().channels[channel].allowlist });
      } else if (action === 'add') {
        if (!identifier) throw new Error('Missing identifier');
        printJson({ channel, ...addAllowlistEntry(channel, identifier) });
      } else if (action === 'remove') {
        if (!identifier) throw new Error('Missing identifier');
        printJson({ channel, ...removeAllowlistEntry(channel, identifier) });
      } else {
        throw new Error('Usage: im-bridge allowlist <list|add|remove> <wechat|imessage> [identifier]');
      }
      break;
    }

    case 'test-send': {
      const channel = args[0];
      const target = args[1];
      let filePath = '';
      const textParts = [];
      for (let i = 2; i < args.length; i += 1) {
        if (args[i] === '--file' && args[i + 1]) {
          filePath = path.resolve(args[i + 1]);
          i += 1;
        } else {
          textParts.push(args[i]);
        }
      }
      const text = textParts.join(' ');
      if ((channel !== 'wechat' && channel !== 'imessage') || !target || (!text && !filePath)) {
        throw new Error('Usage: im-bridge test-send <wechat|imessage> <target> <text> [--file <path>]');
      }
      if (channel === 'wechat') {
        const latest = findLatestSessionForTarget('wechat', target);
        const send = createWechatSender();
        await send({ target, sessionKey: `wechat:${target}`, text, filePath, contextToken: latest?.contextToken || '' });
      } else {
        const send = createIMessageSender();
        await send({ target, sessionKey: `imessage:${target}`, text, filePath });
      }
      printJson({ ok: true, channel, target, text, filePath: filePath || null });
      break;
    }

    case 'set-gemini': {
      const cfg = loadConfig();
      let setDefault = false;
      for (let i = 0; i < args.length; i += 1) {
        const flag = args[i];
        const next = args[i + 1];
        if (flag === '--api-key' && next !== undefined) {
          cfg.backends.gemini.apiKey = next.trim();
          i += 1;
        } else if (flag === '--model' && next !== undefined) {
          cfg.backends.gemini.model = next.trim();
          i += 1;
        } else if (flag === '--base-url' && next !== undefined) {
          cfg.backends.gemini.baseUrl = next.trim().replace(/\/+$/, '');
          i += 1;
        } else if (flag === '--search' && next !== undefined) {
          const val = next.trim().toLowerCase();
          if (val !== 'on' && val !== 'off' && val !== 'true' && val !== 'false') {
            throw new Error('--search must be "on" or "off"');
          }
          cfg.backends.gemini.googleSearch = val === 'on' || val === 'true';
          i += 1;
        } else if (flag === '--default') {
          setDefault = true;
        } else {
          throw new Error(`Unknown or incomplete option for set-gemini: ${flag}`);
        }
      }
      if (setDefault) {
        cfg.defaultBackend = 'gemini';
      }
      const saved = saveConfig(cfg);
      printJson({ ok: true, config: redactConfig(saved) });
      break;
    }

    case 'check-gemini': {
      const cfg = loadConfig();
      const res = await checkGeminiConnection({ config: cfg });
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
          gemini: redacted.backends.gemini,
        });
        break;
      }
      if (requested !== 'antigravity' && requested !== 'gemini') {
        throw new Error('Usage: im-bridge backend [antigravity|gemini]');
      }
      cfg.defaultBackend = requested;
      const saved = saveConfig(cfg);
      printJson({ ok: true, defaultBackend: saved.defaultBackend });
      break;
    }

    case 'install': {
      await cmdInstall(args);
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
