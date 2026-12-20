import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { appleTimestampToMs, extractTextFromAttributedBody } from './attributed-body.mjs';

export function getDefaultChatDbPath() {
  return path.join(os.homedir(), 'Library', 'Messages', 'chat.db');
}

function resolveAttachmentPath(filename) {
  if (!filename) return '';
  if (filename.startsWith('~/')) {
    return path.join(os.homedir(), filename.slice(2));
  }
  return filename;
}

export function checkDbAccess(dbPath = getDefaultChatDbPath()) {
  if (!fs.existsSync(dbPath)) {
    return {
      ok: false,
      dbPath,
      error: `Messages database not found at ${dbPath}`,
      needsFullDiskAccess: false,
    };
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT MAX(ROWID) AS maxRowId FROM message').get();
    return {
      ok: true,
      dbPath,
      maxRowId: Number(row?.maxRowId ?? 0),
    };
  } catch (err) {
    const msg = String(err?.message || err);
    const needsFDA = /authorization|permission|EPERM|EACCES|unable to open/i.test(msg);
    return {
      ok: false,
      dbPath,
      error: msg,
      needsFullDiskAccess: needsFDA,
    };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore.
    }
  }
}

export function getMaxRowId(dbPath = getDefaultChatDbPath()) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare('SELECT MAX(ROWID) AS maxRowId FROM message').get();
    return Number(row?.maxRowId ?? 0);
  } finally {
    db.close();
  }
}

export function fetchAttachmentsForMessage(db, messageRowId) {
  const rows = db.prepare(`
    SELECT a.filename, a.mime_type, a.transfer_name
    FROM attachment a
    INNER JOIN message_attachment_join maj ON maj.attachment_id = a.ROWID
    WHERE maj.message_id = ?
  `).all(messageRowId);

  return rows
    .map((row) => ({
      path: resolveAttachmentPath(row.filename),
      mimeType: row.mime_type || '',
      transferName: row.transfer_name || (row.filename ? path.basename(row.filename) : ''),
    }))
    .filter((att) => Boolean(att.path));
}

export function fetchNewMessages(dbPath = getDefaultChatDbPath(), afterRowId = 0) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(`
      SELECT
        m.ROWID AS rowId,
        m.guid AS guid,
        m.text AS text,
        m.attributedBody AS attributedBody,
        m.is_from_me AS isFromMe,
        CAST(m.date AS TEXT) AS dateVal,
        m.service AS serviceName,
        m.cache_has_attachments AS hasAttachments,
        h.id AS handleId,
        c.guid AS chatGuid,
        c.chat_identifier AS chatIdentifier
      FROM message m
      LEFT JOIN handle h ON h.ROWID = m.handle_id
      LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
      LEFT JOIN chat c ON c.ROWID = cmj.chat_id
      WHERE m.ROWID > ?
        AND COALESCE(m.associated_message_type, 0) = 0
        AND COALESCE(m.item_type, 0) = 0
        AND COALESCE(m.is_system_message, 0) = 0
        AND COALESCE(m.date_retracted, 0) = 0
      ORDER BY m.ROWID ASC
      LIMIT 100
    `).all(Number(afterRowId));

    // Deduplicate in case a message appears in multiple chat_message_join rows.
    const seen = new Set();
    const results = [];
    for (const row of rows) {
      if (seen.has(row.rowId)) continue;
      seen.add(row.rowId);

      let text = typeof row.text === 'string' ? row.text.trim() : '';
      if (!text && row.attributedBody) {
        text = extractTextFromAttributedBody(row.attributedBody);
      }

      const attachments = row.hasAttachments ? fetchAttachmentsForMessage(db, row.rowId) : [];
      const senderId = row.handleId || row.chatIdentifier || '';
      const chatGuid = row.chatGuid || (senderId ? `iMessage;-;${senderId}` : '');

      results.push({
        rowId: Number(row.rowId),
        guid: row.guid || '',
        text,
        isFromMe: Boolean(row.isFromMe),
        dateMs: appleTimestampToMs(row.dateVal),
        senderId,
        chatGuid,
        chatIdentifier: row.chatIdentifier || senderId,
        serviceName: row.serviceName || 'iMessage',
        attachments,
      });
    }
    return results;
  } finally {
    db.close();
  }
}
