import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  downloadMedia,
  getBotQrCode,
  getQrCodeStatus,
  getUpdates,
  sendTextMessage,
  splitTextChunks,
  uploadAndSendMedia,
  WechatApiError,
} from '../src/channels/wechat/client.mjs';
import { decryptAesEcb, encryptAesEcb, parseInboundAesKey } from '../src/channels/wechat/crypto.mjs';

function jsonRes(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

test('getBotQrCode and getQrCodeStatus hit expected endpoints', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url.includes('get_bot_qrcode')) {
      return jsonRes({ qrcode: 'qr-1', qrcode_img_content: 'https://example.com/qr' });
    }
    return jsonRes({ status: 'confirmed', bot_token: 'tok-1', ilink_bot_id: 'bot-1', ilink_user_id: 'u1@im.wechat' });
  };

  const qr = await getBotQrCode('https://ilinkai.weixin.qq.com', { fetchImpl });
  assert.equal(qr.qrcode, 'qr-1');
  const st = await getQrCodeStatus('https://ilinkai.weixin.qq.com', 'qr-1', { fetchImpl });
  assert.equal(st.status, 'confirmed');
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/ilink\/bot\/get_bot_qrcode\?bot_type=3$/);
  assert.match(calls[1].url, /\/ilink\/bot\/get_qrcode_status\?qrcode=qr-1$/);
});

test('getUpdates sends cursor and raises WechatApiError on -14 expired token', async () => {
  let receivedBody;
  const okFetch = async (_url, opts) => {
    receivedBody = JSON.parse(opts.body);
    assert.equal(opts.headers.Authorization, 'Bearer my-tok');
    assert.equal(opts.headers.AuthorizationType, 'ilink_bot_token');
    assert.ok(opts.headers['X-WECHAT-UIN']);
    return jsonRes({ get_updates_buf: 'cur-2', msgs: [] });
  };
  const r = await getUpdates({ botToken: 'my-tok', cursor: 'cur-1', fetchImpl: okFetch });
  assert.equal(receivedBody.get_updates_buf, 'cur-1');
  assert.equal(r.get_updates_buf, 'cur-2');

  const expiredFetch = async () => jsonRes({ errcode: -14, errmsg: 'session expired' });
  await assert.rejects(
    () => getUpdates({ botToken: 'my-tok', fetchImpl: expiredFetch }),
    (err) => err instanceof WechatApiError && err.errcode === -14,
  );
});

test('sendTextMessage splits long text and echoes context_token; reports -2 error', async () => {
  assert.ok(splitTextChunks('a'.repeat(8000), 3500).length >= 3);

  const sentBodies = [];
  const fetchImpl = async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return jsonRes({ ret: 0 });
  };
  await sendTextMessage({
    botToken: 'tok',
    toUserId: 'u1@im.wechat',
    contextToken: 'ctx-123',
    text: `${'line\n'.repeat(800)}end`,
    fetchImpl,
  });
  assert.ok(sentBodies.length >= 2);
  assert.equal(sentBodies[0].msg.context_token, 'ctx-123');
  assert.equal(sentBodies[0].msg.message_type, 2);
  assert.equal(sentBodies[0].msg.message_state, 2);

  const err2Fetch = async () => jsonRes({ errcode: -2, errmsg: 'window expired' });
  await assert.rejects(
    () => sendTextMessage({ botToken: 'tok', toUserId: 'u1@im.wechat', contextToken: 'ctx-123', text: 'hi', fetchImpl: err2Fetch }),
    (err) => err instanceof WechatApiError && err.errcode === -2,
  );
});

test('uploadAndSendMedia encrypts file, uploads to CDN, reads x-encrypted-param, sends image_item & file_item', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-wx-'));
  const imgPath = path.join(tmpDir, 'test.png');
  const txtPath = path.join(tmpDir, 'note.txt');
  const imgBytes = Buffer.from('fake-png-content-123456');
  const txtBytes = Buffer.from('hello world document');
  fs.writeFileSync(imgPath, imgBytes);
  fs.writeFileSync(txtPath, txtBytes);

  try {
    const events = [];
    let lastAesKeyHex = '';
    const fetchImpl = async (url, opts) => {
      if (url.includes('/getuploadurl')) {
        const body = JSON.parse(opts.body);
        lastAesKeyHex = body.aeskey;
        events.push({ step: 'getuploadurl', body });
        return jsonRes({ upload_param: 'up-param-1' });
      }
      if (url.includes('novac2c.cdn.weixin.qq.com/c2c/upload')) {
        const cipherBuf = Buffer.from(opts.body);
        const decrypted = decryptAesEcb(cipherBuf, lastAesKeyHex);
        events.push({ step: 'upload', decrypted });
        return new Response('', { status: 200, headers: { 'x-encrypted-param': 'dl-param-999' } });
      }
      if (url.includes('/sendmessage')) {
        const body = JSON.parse(opts.body);
        events.push({ step: 'sendmessage', body });
        return jsonRes({ ret: 0 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const rImg = await uploadAndSendMedia({
      botToken: 'tok',
      toUserId: 'u1@im.wechat',
      contextToken: 'ctx-1',
      filePath: imgPath,
      fetchImpl,
    });
    assert.equal(rImg.kind, 'image');
    const imgSend = events.find((e) => e.step === 'sendmessage').body.msg.item_list[0];
    assert.equal(imgSend.type, 2);
    assert.equal(imgSend.image_item.media.encrypt_query_param, 'dl-param-999');
    assert.deepEqual(events.find((e) => e.step === 'upload').decrypted, imgBytes);
    assert.deepEqual(parseInboundAesKey(imgSend.image_item.media.aes_key), Buffer.from(lastAesKeyHex, 'hex'));

    events.length = 0;
    const rFile = await uploadAndSendMedia({
      botToken: 'tok',
      toUserId: 'u1@im.wechat',
      contextToken: 'ctx-1',
      filePath: txtPath,
      fetchImpl,
    });
    assert.equal(rFile.kind, 'file');
    const fileSend = events.find((e) => e.step === 'sendmessage').body.msg.item_list[0];
    assert.equal(fileSend.type, 4);
    assert.equal(fileSend.file_item.file_name, 'note.txt');
    assert.equal(fileSend.file_item.len, String(txtBytes.length));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('downloadMedia decrypts CDN payload cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-wxdl-'));
  const destPath = path.join(tmpDir, 'out.bin');
  const keyHex = '00112233445566778899aabbccddeeff';
  const plaintext = Buffer.from('secret inbound image bytes');
  const ciphertext = encryptAesEcb(plaintext, keyHex);
  const aesKeyB64 = Buffer.from(keyHex, 'hex').toString('base64');

  try {
    const fetchImpl = async () => new Response(ciphertext, { status: 200 });
    await downloadMedia({
      encryptQueryParam: 'enc-1',
      aesKeyB64,
      destPath,
      fetchImpl,
    });
    assert.deepEqual(fs.readFileSync(destPath), plaintext);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
