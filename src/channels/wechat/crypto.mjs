import crypto from 'node:crypto';

export function generateWechatUin() {
  const num = crypto.randomInt(1, 0xffffffff);
  return Buffer.from(String(num), 'utf8').toString('base64');
}

export function generateAesKeyHex() {
  return crypto.randomBytes(16).toString('hex');
}

export function generateFileKeyHex() {
  return crypto.randomBytes(16).toString('hex');
}

export function parseInboundAesKey(aesKeyB64) {
  if (!aesKeyB64 || typeof aesKeyB64 !== 'string') {
    throw new Error('Missing aes_key for WeChat media decryption');
  }
  const decoded = Buffer.from(aesKeyB64.trim(), 'base64');
  if (decoded.length === 16) {
    return decoded;
  }
  if (decoded.length === 32) {
    const asText = decoded.toString('utf8');
    if (/^[0-9a-fA-F]{32}$/.test(asText)) {
      return Buffer.from(asText, 'hex');
    }
  }
  throw new Error(`Invalid WeChat aes_key length after base64 decode: ${decoded.length} bytes`);
}

export function encodeOutboundAesKey(hexKey) {
  if (typeof hexKey !== 'string' || !/^[0-9a-fA-F]{32}$/.test(hexKey)) {
    throw new Error('Outbound aeskey must be a 32-character hex string');
  }
  return Buffer.from(hexKey.toLowerCase(), 'utf8').toString('base64');
}

export function encryptAesEcb(plaintextBuf, keyBufOrHex) {
  const keyBuf = typeof keyBufOrHex === 'string' ? Buffer.from(keyBufOrHex, 'hex') : keyBufOrHex;
  if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== 16) {
    throw new Error('AES-128-ECB key must be 16 bytes');
  }
  const cipher = crypto.createCipheriv('aes-128-ecb', keyBuf, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
}

export function decryptAesEcb(ciphertextBuf, keyBufOrHex) {
  const keyBuf = typeof keyBufOrHex === 'string' ? Buffer.from(keyBufOrHex, 'hex') : keyBufOrHex;
  if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== 16) {
    throw new Error('AES-128-ECB key must be 16 bytes');
  }
  const decipher = crypto.createDecipheriv('aes-128-ecb', keyBuf, null);
  decipher.setAutoPadding(true);
  return Buffer.concat([decipher.update(ciphertextBuf), decipher.final()]);
}

export function md5Hex(buf) {
  return crypto.createHash('md5').update(buf).digest('hex');
}
