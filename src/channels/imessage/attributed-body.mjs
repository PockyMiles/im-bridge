const APPLE_EPOCH_MS = 978307200000; // 2001-01-01T00:00:00.000Z
const NS_THRESHOLD = 1_000_000_000_000n;

export function appleTimestampToMs(dateVal) {
  if (dateVal === null || dateVal === undefined || dateVal === '') return 0;

  let big;
  if (typeof dateVal === 'bigint') {
    big = dateVal;
  } else if (typeof dateVal === 'string') {
    const trimmed = dateVal.trim();
    if (!/^-?\d+$/.test(trimmed)) return 0;
    big = BigInt(trimmed);
  } else if (typeof dateVal === 'number') {
    if (!Number.isFinite(dateVal) || dateVal === 0) return 0;
    big = BigInt(Math.trunc(dateVal));
  } else {
    return 0;
  }

  if (big === 0n) return 0;
  const abs = big < 0n ? -big : big;
  // macOS High Sierra+ stores nanoseconds since 2001-01-01; older versions store seconds.
  if (abs >= NS_THRESHOLD) {
    return APPLE_EPOCH_MS + Number(big / 1_000_000n);
  }
  return APPLE_EPOCH_MS + Number(big * 1000n);
}

function cleanExtractedText(raw) {
  return String(raw ?? '')
    .replace(/\uFFFC/g, '') // Object replacement char (attachment placeholder)
    .replace(/\uFFFD/g, '') // Replacement char
    .replace(/\r\n/g, '\n')
    .trim();
}

export function extractTextFromAttributedBody(blob) {
  if (!blob) return '';
  const buf = Buffer.isBuffer(blob)
    ? blob
    : blob instanceof Uint8Array
      ? Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength)
      : null;
  if (!buf || buf.length === 0) return '';

  // Primary strategy: typedstream NSString marker followed by '+' (0x2b) and length byte(s).
  const nsStringMarker = Buffer.from('NSString', 'ascii');
  let searchFrom = 0;
  while (searchFrom < buf.length) {
    const idx = buf.indexOf(nsStringMarker, searchFrom);
    if (idx === -1) break;
    searchFrom = idx + nsStringMarker.length;

    // Look for 0x2b ('+') shortly after NSString (usually within 10 bytes, e.g. \x01\x94\x84\x01+).
    const plusSearchEnd = Math.min(buf.length, idx + nsStringMarker.length + 12);
    const plusIdx = buf.indexOf(0x2b, idx + nsStringMarker.length);
    if (plusIdx !== -1 && plusIdx < plusSearchEnd) {
      const lenPos = plusIdx + 1;
      if (lenPos >= buf.length) continue;

      const firstByte = buf[lenPos];
      let textLen = 0;
      let textStart = lenPos + 1;

      if (firstByte < 0x80) {
        textLen = firstByte;
      } else if (firstByte === 0x81 && lenPos + 3 <= buf.length) {
        textLen = buf.readUInt16LE(lenPos + 1);
        textStart = lenPos + 3;
      } else if (firstByte === 0x82 && lenPos + 5 <= buf.length) {
        textLen = buf.readUInt32LE(lenPos + 1);
        textStart = lenPos + 5;
      } else if (firstByte === 0x83 && lenPos + 9 <= buf.length) {
        textLen = Number(buf.readBigUInt64LE(lenPos + 1));
        textStart = lenPos + 9;
      } else {
        continue;
      }

      if (textLen > 0 && textStart + textLen <= buf.length) {
        const text = cleanExtractedText(buf.subarray(textStart, textStart + textLen).toString('utf8'));
        if (text) return text;
      }
    }
  }

  // Fallback strategy: find UTF-8 slice between NSString preamble and NSDictionary/NSNumber/iI marker.
  const firstIdx = buf.indexOf(nsStringMarker);
  if (firstIdx !== -1) {
    let start = firstIdx + nsStringMarker.length;
    while (start < buf.length && (buf[start] < 0x20 || buf[start] === 0x94 || buf[start] === 0x84 || buf[start] === 0x2b)) {
      start += 1;
    }
    const endMarkers = ['NSDictionary', 'NSNumber', '__kIM'];
    let end = buf.length;
    for (const marker of endMarkers) {
      const mIdx = buf.indexOf(Buffer.from(marker, 'ascii'), start);
      if (mIdx !== -1 && mIdx < end) end = mIdx;
    }
    // Strip trailing control/typedstream framing bytes.
    while (end > start && buf[end - 1] < 0x20) {
      end -= 1;
    }
    const raw = buf.subarray(start, end).toString('utf8').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
    const cleaned = cleanExtractedText(raw);
    if (cleaned) return cleaned;
  }

  return '';
}
