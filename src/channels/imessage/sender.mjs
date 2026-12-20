import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const CHAT_GUID_RE = /^(?:iMessage|SMS|any);[+-];.+$/i;

const SEND_TEXT_BY_CHAT_GUID = `
on run argv
  set targetGuid to item 1 of argv
  set msgText to item 2 of argv
  tell application "Messages"
    set targetChat to chat id targetGuid
    send msgText to targetChat
  end tell
end run
`;

const SEND_TEXT_BY_BUDDY = `
on run argv
  set targetHandle to item 1 of argv
  set msgText to item 2 of argv
  tell application "Messages"
    try
      set imService to 1st service whose service type = iMessage
      set targetBuddy to participant targetHandle of imService
      send msgText to targetBuddy
    on error
      set smsService to 1st service whose service type = SMS
      set targetBuddy to participant targetHandle of smsService
      send msgText to targetBuddy
    end try
  end tell
end run
`;

const SEND_FILE_BY_CHAT_GUID = `
on run argv
  set targetGuid to item 1 of argv
  set filePath to item 2 of argv
  tell application "Messages"
    set targetChat to chat id targetGuid
    send (POSIX file filePath) to targetChat
  end tell
end run
`;

const SEND_FILE_BY_BUDDY = `
on run argv
  set targetHandle to item 1 of argv
  set filePath to item 2 of argv
  tell application "Messages"
    try
      set imService to 1st service whose service type = iMessage
      set targetBuddy to participant targetHandle of imService
      send (POSIX file filePath) to targetBuddy
    on error
      set smsService to 1st service whose service type = SMS
      set targetBuddy to participant targetHandle of smsService
      send (POSIX file filePath) to targetBuddy
    end try
  end tell
end run
`;

export function isChatGuid(target) {
  return CHAT_GUID_RE.test(String(target || '').trim());
}

export async function checkAutomationAccess({ execFileImpl = execFileAsync } = {}) {
  try {
    const { stdout } = await execFileImpl('osascript', ['-e', 'tell application "Messages" to get name'], { timeout: 10_000 });
    return { ok: true, appName: String(stdout || '').trim() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export async function sendIMessageText(target, text, { execFileImpl = execFileAsync } = {}) {
  const cleanTarget = String(target || '').trim();
  const cleanText = String(text ?? '');
  if (!cleanTarget) throw new Error('Missing iMessage target');
  if (!cleanText.trim()) return { skipped: true };

  const script = isChatGuid(cleanTarget) ? SEND_TEXT_BY_CHAT_GUID : SEND_TEXT_BY_BUDDY;
  await execFileImpl('osascript', ['-e', script, cleanTarget, cleanText], { timeout: 20_000 });
  return { ok: true, target: cleanTarget, kind: 'text' };
}

export async function sendIMessageFile(target, filePath, { execFileImpl = execFileAsync } = {}) {
  const cleanTarget = String(target || '').trim();
  if (!cleanTarget) throw new Error('Missing iMessage target');
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const script = isChatGuid(cleanTarget) ? SEND_FILE_BY_CHAT_GUID : SEND_FILE_BY_BUDDY;
  await execFileImpl('osascript', ['-e', script, cleanTarget, filePath], { timeout: 30_000 });
  return { ok: true, target: cleanTarget, kind: 'file', filePath };
}
