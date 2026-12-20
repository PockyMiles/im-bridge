import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import {
  decryptAesEcb,
  encodeOutboundAesKey,
  encryptAesEcb,
  generateAesKeyHex,
  generateWechatUin,
  parseInboundAesKey,
} from '../src/channels/wechat/crypto.mjs';

test('AES-128-ECB round-trip encryption and decryption', () => {
  const keyHex = generateAesKeyHex();
  assert.match(keyHex, /^[0-9a-f]{32}$/);

  const plaintext = Buffer.from('Hello WeChat iLink 加密测试 1234567890!', 'utf8');
  const ciphertext = encryptAesEcb(plaintext, keyHex);
  assert.notDeepEqual(ciphertext, plaintext);

  const decrypted = decryptAesEcb(ciphertext, keyHex);
  assert.deepEqual(decrypted, plaintext);
});

test('parseInboundAesKey accepts both base64(16 raw bytes) and base64(32 hex chars)', () => {
  const rawKey = crypto.randomBytes(16);
  const b64Raw = rawKey.toString('base64');
  assert.deepEqual(parseInboundAesKey(b64Raw), rawKey);

  const hexKey = rawKey.toString('hex');
  const b64Hex = encodeOutboundAesKey(hexKey);
  assert.deepEqual(parseInboundAesKey(b64Hex), rawKey);

  assert.throws(() => parseInboundAesKey(Buffer.from('short').toString('base64')));
});

test('generateWechatUin returns base64-encoded positive uint32 decimal string', () => {
  const uin = generateWechatUin();
  const decoded = Buffer.from(uin, 'base64').toString('utf8');
  assert.match(decoded, /^\d+$/);
  const n = Number(decoded);
  assert.ok(n >= 1 && n < 0xffffffff);
});
