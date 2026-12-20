import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, test } from 'node:test';
import { appleTimestampToMs, extractTextFromAttributedBody } from '../src/channels/imessage/attributed-body.mjs';
import { fetchNewMessages } from '../src/channels/imessage/db.mjs';
import { isChatGuid } from '../src/channels/imessage/sender.mjs';
import { isRecentlySentByBot, recordOutboundMessage } from '../src/core/state.mjs';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-im-'));
  process.env.IM_BRIDGE_DATA_DIR = tmpDir;
});

afterEach(() => {
  delete process.env.IM_BRIDGE_DATA_DIR;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function buildTypedStreamNSString(text) {
  const textBuf = Buffer.from(text, 'utf8');
  const header = Buffer.from('streamtyped\x81\x03NSAttributedString\x00NSObject\x00NSString\x01\x94\x84\x01+', 'latin1');
  let lenBuf;
  if (textBuf.length < 0x80) {
    lenBuf = Buffer.from([textBuf.length]);
  } else {
    lenBuf = Buffer.alloc(3);
    lenBuf[0] = 0x81;
    lenBuf.writeUInt16LE(textBuf.length, 1);
  }
  const trailer = Buffer.from('\x86\x84\x02iI\x01NSDictionary', 'latin1');
  return Buffer.concat([header, lenBuf, textBuf, trailer]);
}

test('extractTextFromAttributedBody handles short text, >128 byte 0x81 length, and strips U+FFFC', () => {
  const shortBlob = buildTypedStreamNSString('你好 \uFFFC世界');
  assert.equal(extractTextFromAttributedBody(shortBlob), '你好 世界');

  const longText = 'Antigravity iMessage '.repeat(12).trim();
  assert.ok(Buffer.byteLength(longText, 'utf8') > 128);
  const longBlob = buildTypedStreamNSString(longText);
  assert.equal(extractTextFromAttributedBody(longBlob), longText);
});

test('appleTimestampToMs converts nanoseconds, seconds, strings, and 64-bit bigints accurately', () => {
  const APPLE_EPOCH_MS = 978307200000;
  assert.equal(appleTimestampToMs(1000 * 1e9), APPLE_EPOCH_MS + 1_000_000);
  assert.equal(appleTimestampToMs(1000), APPLE_EPOCH_MS + 1_000_000);
  assert.equal(appleTimestampToMs('819469460338999936'), APPLE_EPOCH_MS + 819469460338);
  assert.equal(appleTimestampToMs(819469460338999936n), APPLE_EPOCH_MS + 819469460338);
  assert.equal(appleTimestampToMs(0), 0);
});

test('fetchNewMessages reads 64-bit Apple nanosecond timestamps via CAST AS TEXT without overflow', () => {
  const dbPath = path.join(tmpDir, 'chat.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, chat_identifier TEXT);
    CREATE TABLE message (
      ROWID INTEGER PRIMARY KEY,
      guid TEXT,
      text TEXT,
      attributedBody BLOB,
      is_from_me INTEGER,
      date INTEGER,
      service TEXT,
      cache_has_attachments INTEGER,
      handle_id INTEGER,
      associated_message_type INTEGER,
      item_type INTEGER,
      is_system_message INTEGER,
      date_retracted INTEGER
    );
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    INSERT INTO handle VALUES (1, '+8615356745263');
    INSERT INTO chat VALUES (1, 'any;-;+8615356745263', '+8615356745263');
    INSERT INTO message VALUES (1, 'g-1', '@ag hi', NULL, 0, 819469460338999936, 'iMessage', 0, 1, 0, 0, 0, 0);
    INSERT INTO chat_message_join VALUES (1, 1);
  `);
  db.close();

  const rows = fetchNewMessages(dbPath, 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, '@ag hi');
  assert.equal(rows[0].dateMs, 978307200000 + 819469460338);
});

test('isChatGuid recognizes iMessage/SMS/any chat GUIDs', () => {
  assert.equal(isChatGuid('iMessage;-;+8613800138000'), true);
  assert.equal(isChatGuid('SMS;-;alice@example.com'), true);
  assert.equal(isChatGuid('+8613800138000'), false);
});

test('recordOutboundMessage + isRecentlySentByBot prevents iMessage self-reply loops across chat GUIDs', () => {
  recordOutboundMessage('imessage', 'iMessage;-;+8613800138000', 'Bot reply text');
  assert.equal(isRecentlySentByBot('iMessage;-;+8613800138000', 'Bot reply text', 60_000), true);
  assert.equal(isRecentlySentByBot('iMessage;-;+8613800138000', 'Different user text', 60_000), false);
  assert.equal(isRecentlySentByBot('iMessage;-;+8613900000000', 'Bot reply text', 60_000), false);

  recordOutboundMessage('imessage', '+8615356745263', 'Hello self');
  assert.equal(isRecentlySentByBot('any;-;+8615356745263', 'Hello self', 120_000), true);
});
