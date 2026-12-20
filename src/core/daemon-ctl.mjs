import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDataDir, getDataDir, getLogPath, writeFileAtomic } from './config.mjs';

export const DEFAULT_LAUNCHD_LABEL = 'com.antigravity.im-bridge';
export const DEFAULT_SYSTEMD_UNIT = 'im-bridge.service';

export function getDaemonPidPath() {
  return path.join(getDataDir(), 'daemon.pid');
}

export function getDaemonStdoutPath() {
  return path.join(getDataDir(), 'daemon-stdout.log');
}

export function getServicePath({ platform = process.platform, homeDir = os.homedir(), label = DEFAULT_LAUNCHD_LABEL } = {}) {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'LaunchAgents', `${label}.plist`);
  }
  if (platform === 'linux') {
    return path.join(homeDir, '.config', 'systemd', 'user', DEFAULT_SYSTEMD_UNIT);
  }
  return '';
}

export function readDaemonPid() {
  const pidPath = getDaemonPidPath();
  if (!fs.existsSync(pidPath)) return null;
  try {
    const raw = fs.readFileSync(pidPath, 'utf8').trim();
    const pid = Number.parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function getDaemonStatus({ platform = process.platform, homeDir = os.homedir() } = {}) {
  const pid = readDaemonPid();
  const running = pid !== null && isProcessAlive(pid);
  const servicePath = getServicePath({ platform, homeDir });
  return {
    running,
    pid: running ? pid : null,
    pidPath: getDaemonPidPath(),
    logPath: getDaemonStdoutPath(),
    bridgeLogPath: getLogPath(),
    servicePath,
    serviceInstalled: Boolean(servicePath && fs.existsSync(servicePath)),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startDaemonProcess({
  repoRoot,
  entryScript,
  nodeBin = process.execPath,
  waitMs = 250,
} = {}) {
  ensureDataDir();
  const current = getDaemonStatus();
  if (current.running) {
    return {
      ok: true,
      alreadyRunning: true,
      pid: current.pid,
      logPath: current.logPath,
      pidPath: current.pidPath,
    };
  }

  const resolvedEntry = entryScript || path.join(repoRoot, 'src', 'daemon', 'index.mjs');
  const logPath = getDaemonStdoutPath();
  const outFd = fs.openSync(logPath, 'a', 0o600);

  let child;
  try {
    child = spawn(nodeBin, [resolvedEntry], {
      cwd: repoRoot,
      env: process.env,
      detached: true,
      stdio: ['ignore', outFd, outFd],
    });
    child.unref();
  } finally {
    try {
      fs.closeSync(outFd);
    } catch {
      // Ignore.
    }
  }

  if (!child?.pid) {
    throw new Error('Failed to start daemon process (no PID returned)');
  }

  writeFileAtomic(getDaemonPidPath(), `${child.pid}\n`, 0o600);

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  if (!isProcessAlive(child.pid)) {
    try {
      fs.rmSync(getDaemonPidPath(), { force: true });
    } catch {
      // Ignore.
    }
    throw new Error(`Daemon exited immediately after start. Check logs at ${logPath}`);
  }

  return {
    ok: true,
    alreadyRunning: false,
    pid: child.pid,
    logPath,
    pidPath: getDaemonPidPath(),
  };
}

export async function stopDaemonProcess({ waitMs = 3000 } = {}) {
  const pidPath = getDaemonPidPath();
  const pid = readDaemonPid();
  if (pid === null) {
    return { ok: true, stopped: false, reason: 'not_running', pid: null };
  }

  if (!isProcessAlive(pid)) {
    try {
      fs.rmSync(pidPath, { force: true });
    } catch {
      // Ignore.
    }
    return { ok: true, stopped: false, reason: 'stale_pid_removed', pid };
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    if (err?.code === 'ESRCH') {
      try {
        fs.rmSync(pidPath, { force: true });
      } catch {
        // Ignore.
      }
      return { ok: true, stopped: false, reason: 'already_exited', pid };
    }
    throw err;
  }

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && isProcessAlive(pid)) {
    await sleep(50);
  }

  let forced = false;
  if (isProcessAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
      forced = true;
    } catch {
      // Ignore.
    }
    const killDeadline = Date.now() + 1000;
    while (Date.now() < killDeadline && isProcessAlive(pid)) {
      await sleep(50);
    }
  }

  try {
    fs.rmSync(pidPath, { force: true });
  } catch {
    // Ignore.
  }

  return {
    ok: true,
    stopped: !isProcessAlive(pid),
    forced,
    pid,
  };
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildLaunchdPlist({ repoRoot, dataDir = getDataDir(), label = DEFAULT_LAUNCHD_LABEL }) {
  const launcher = path.join(repoRoot, 'bin', 'run-node.sh');
  const daemonEntry = path.join(repoRoot, 'src', 'daemon', 'index.mjs');
  const stdoutLog = path.join(dataDir, 'daemon-stdout.log');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    '    <string>/bin/sh</string>',
    `    <string>${escapeXml(launcher)}</string>`,
    `    <string>${escapeXml(daemonEntry)}</string>`,
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${escapeXml(repoRoot)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>IM_BRIDGE_DATA_DIR</key>',
    `    <string>${escapeXml(dataDir)}</string>`,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(stdoutLog)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(stdoutLog)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function quoteSystemdArg(value) {
  return `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function buildSystemdUnit({ repoRoot, dataDir = getDataDir() }) {
  const launcher = path.join(repoRoot, 'bin', 'run-node.sh');
  const daemonEntry = path.join(repoRoot, 'src', 'daemon', 'index.mjs');
  return [
    '[Unit]',
    'Description=WeChat Bridge Daemon (im-bridge)',
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${repoRoot}`,
    `Environment=${quoteSystemdArg(`IM_BRIDGE_DATA_DIR=${dataDir}`)}`,
    `ExecStart=/bin/sh ${quoteSystemdArg(launcher)} ${quoteSystemdArg(daemonEntry)}`,
    'Restart=always',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

function defaultExecRunner(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function installDaemonService({
  repoRoot,
  platform = process.platform,
  homeDir = os.homedir(),
  execRunner = defaultExecRunner,
} = {}) {
  ensureDataDir();
  const dataDir = getDataDir();
  const servicePath = getServicePath({ platform, homeDir });
  if (!servicePath) {
    throw new Error(`Unsupported platform for service install: ${platform}`);
  }

  fs.mkdirSync(path.dirname(servicePath), { recursive: true });

  if (platform === 'darwin') {
    const content = buildLaunchdPlist({ repoRoot, dataDir });
    writeFileAtomic(servicePath, content, 0o644);
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    let loaded = false;
    let loadError = '';
    try {
      try {
        execRunner('launchctl', ['bootout', `gui/${uid}/${DEFAULT_LAUNCHD_LABEL}`]);
      } catch {
        // Ignore if not loaded yet.
      }
      execRunner('launchctl', ['bootstrap', `gui/${uid}`, servicePath]);
      loaded = true;
    } catch (err) {
      try {
        execRunner('launchctl', ['load', '-w', servicePath]);
        loaded = true;
      } catch (err2) {
        loadError = err2?.message || err?.message || String(err);
      }
    }
    return {
      ok: true,
      platform,
      servicePath,
      label: DEFAULT_LAUNCHD_LABEL,
      loaded,
      loadError: loadError || null,
    };
  }

  if (platform === 'linux') {
    const content = buildSystemdUnit({ repoRoot, dataDir });
    writeFileAtomic(servicePath, content, 0o644);
    let loaded = false;
    let loadError = '';
    try {
      execRunner('systemctl', ['--user', 'daemon-reload']);
      execRunner('systemctl', ['--user', 'enable', '--now', DEFAULT_SYSTEMD_UNIT]);
      loaded = true;
    } catch (err) {
      loadError = err?.message || String(err);
    }
    return {
      ok: true,
      platform,
      servicePath,
      unit: DEFAULT_SYSTEMD_UNIT,
      loaded,
      loadError: loadError || null,
    };
  }

  throw new Error(`Unsupported platform for service install: ${platform}`);
}

export function uninstallDaemonService({
  platform = process.platform,
  homeDir = os.homedir(),
  execRunner = defaultExecRunner,
} = {}) {
  const servicePath = getServicePath({ platform, homeDir });
  if (!servicePath) {
    throw new Error(`Unsupported platform for service uninstall: ${platform}`);
  }

  if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    try {
      execRunner('launchctl', ['bootout', `gui/${uid}/${DEFAULT_LAUNCHD_LABEL}`]);
    } catch {
      try {
        execRunner('launchctl', ['unload', '-w', servicePath]);
      } catch {
        // Ignore if not loaded.
      }
    }
  } else if (platform === 'linux') {
    try {
      execRunner('systemctl', ['--user', 'disable', '--now', DEFAULT_SYSTEMD_UNIT]);
    } catch {
      // Ignore if not loaded.
    }
    try {
      execRunner('systemctl', ['--user', 'daemon-reload']);
    } catch {
      // Ignore.
    }
  }

  const existed = fs.existsSync(servicePath);
  if (existed) {
    fs.rmSync(servicePath, { force: true });
  }
  return { ok: true, platform, servicePath, removed: existed };
}

export function tailFile(filePath, lines = 50) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  const content = fs.readFileSync(filePath, 'utf8');
  const all = content.split(/\r?\n/);
  return all.slice(-Math.max(1, lines)).join('\n');
}
