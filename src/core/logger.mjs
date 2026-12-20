import fs from 'node:fs';
import { ensureDataDir, getLogPath } from './config.mjs';

export function log(level, scope, message, meta) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    scope,
    message,
    ...(meta !== undefined ? { meta } : {}),
  };
  const line = `${JSON.stringify(entry)}\n`;
  try {
    ensureDataDir();
    fs.appendFileSync(getLogPath(), line, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Best-effort file logging.
  }
  if (process.env.IM_BRIDGE_STDIO_MCP !== '1') {
    process.stderr.write(`[${entry.ts}] [${level}] [${scope}] ${message}${meta !== undefined ? ` ${JSON.stringify(meta)}` : ''}\n`);
  }
}

export const logger = {
  info: (scope, message, meta) => log('INFO', scope, message, meta),
  warn: (scope, message, meta) => log('WARN', scope, message, meta),
  error: (scope, message, meta) => log('ERROR', scope, message, meta),
};
