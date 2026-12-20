import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  dispatchToOpenAi,
  OpenAiApiError,
  selectApiMode,
} from '../src/backends/openai.mjs';
import {
  createDefaultConfig,
  isLocalBaseUrl,
  isOpenAiConfigured,
  normalizeOpenAiBaseUrl,
} from '../src/core/config.mjs';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-openai-'));
  delete process.env.OPENAI_API_KEY;
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('normalizeOpenAiBaseUrl and isLocalBaseUrl handle official, proxy, and local URLs', () => {
  assert.equal(normalizeOpenAiBaseUrl('https://api.openai.com'), 'https://api.openai.com/v1');
  assert.equal(normalizeOpenAiBaseUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1');
  assert.equal(normalizeOpenAiBaseUrl('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1');
  assert.equal(normalizeOpenAiBaseUrl('https://open.bigmodel.cn/api/paas/v4/'), 'https://open.bigmodel.cn/api/paas/v4');
  assert.equal(isLocalBaseUrl('http://localhost:11434/v1'), true);
  assert.equal(isLocalBaseUrl('http://127.0.0.1:8000/v1'), true);
  assert.equal(isLocalBaseUrl('https://api.openai.com/v1'), false);

  assert.equal(selectApiMode({ apiMode: 'auto', baseUrl: 'https://api.openai.com/v1', webSearch: true }), 'responses');
  assert.equal(selectApiMode({ apiMode: 'auto', baseUrl: 'https://api.openai.com/v1', webSearch: false }), 'chat');
  assert.equal(selectApiMode({ apiMode: 'auto', baseUrl: 'https://api.deepseek.com/v1', webSearch: true }), 'chat');
  assert.equal(selectApiMode({ apiMode: 'responses', baseUrl: 'https://proxy.example/v1', webSearch: false }), 'responses');
});

test('dispatchToOpenAi Chat Completions supports image, PDF, text files, and trims history without base64', async () => {
  const cfg = createDefaultConfig();
  cfg.backends.openai.apiKey = 'sk-test-123';
  cfg.backends.openai.maxHistoryTurns = 2;

  const imgPath = path.join(tmpDir, 'photo.png');
  const pdfPath = path.join(tmpDir, 'doc.pdf');
  const txtPath = path.join(tmpDir, 'notes.txt');
  fs.writeFileSync(imgPath, Buffer.from('fake-png-bytes'));
  fs.writeFileSync(pdfPath, Buffer.from('%PDF-1.4 fake'));
  fs.writeFileSync(txtPath, 'important text note', 'utf8');

  let receivedUrl = '';
  let receivedAuth = '';
  let receivedBody = null;

  const fetchImpl = async (url, opts) => {
    receivedUrl = url;
    receivedAuth = opts.headers.Authorization;
    receivedBody = JSON.parse(opts.body);
    return jsonRes({
      choices: [{ message: { content: 'Analyzed all 3 attachments.' } }],
    });
  };

  const priorHistory = [
    { role: 'user', content: 'turn1' },
    { role: 'assistant', content: 'reply1' },
    { role: 'user', content: 'turn2' },
    { role: 'assistant', content: 'reply2' },
  ];

  const out = await dispatchToOpenAi({
    config: cfg,
    session: { openaiModel: 'gpt-4o', webSearch: false, openaiHistory: priorHistory },
    msg: {
      text: 'Check these',
      attachments: [
        { path: imgPath, fileName: 'photo.png' },
        { path: pdfPath, fileName: 'doc.pdf' },
        { path: txtPath, fileName: 'notes.txt' },
      ],
    },
    fetchImpl,
  });

  assert.equal(receivedUrl, 'https://api.openai.com/v1/chat/completions');
  assert.equal(receivedAuth, 'Bearer sk-test-123');
  assert.equal(receivedBody.model, 'gpt-4o');
  assert.equal(receivedBody.messages[0].role, 'system');

  const userMsg = receivedBody.messages[receivedBody.messages.length - 1];
  assert.equal(userMsg.role, 'user');
  assert.equal(userMsg.content[0].text, 'Check these');
  assert.match(userMsg.content[1].image_url.url, /^data:image\/png;base64,/);
  assert.equal(userMsg.content[2].type, 'file');
  assert.equal(userMsg.content[2].file.filename, 'doc.pdf');
  assert.match(userMsg.content[3].text, /important text note/);

  assert.equal(out.replyText, 'Analyzed all 3 attachments.');
  assert.equal(out.apiUsed, 'chat');
  assert.equal(out.nextHistory.length, 4);
  assert.equal(out.nextHistory[0].role, 'user');
  const serialized = JSON.stringify(out.nextHistory);
  assert.doesNotMatch(serialized, /base64/);
  assert.match(serialized, /\[Attachment: photo\.png \(image\/png\)\]/);
  assert.match(serialized, /\[Attachment: doc\.pdf \(application\/pdf\)\]/);
  assert.match(serialized, /\[Attachment: notes\.txt\]/);
});

test('dispatchToOpenAi uses Responses API for webSearch and appends url_citation sources', async () => {
  const cfg = createDefaultConfig();
  cfg.backends.openai.apiKey = 'sk-official';
  cfg.backends.openai.webSearch = true;

  const imgPath = path.join(tmpDir, 'shot.jpg');
  fs.writeFileSync(imgPath, Buffer.from('fake-jpg'));

  let receivedUrl = '';
  let receivedBody = null;

  const out = await dispatchToOpenAi({
    config: cfg,
    session: { openaiHistory: [] },
    msg: { text: 'Latest news?', attachments: [{ path: imgPath, fileName: 'shot.jpg' }] },
    fetchImpl: async (url, opts) => {
      receivedUrl = url;
      receivedBody = JSON.parse(opts.body);
      return jsonRes({
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: 'Here is today update.',
                annotations: [
                  { type: 'url_citation', title: 'Site A', url: 'https://a.example' },
                  { type: 'url_citation', title: 'Site A dup', url: 'https://a.example' },
                  { type: 'url_citation', title: 'Site B', url: 'https://b.example' },
                ],
              },
            ],
          },
        ],
      });
    },
  });

  assert.equal(receivedUrl, 'https://api.openai.com/v1/responses');
  assert.deepEqual(receivedBody.tools, [{ type: 'web_search' }]);
  assert.equal(receivedBody.input[0].content[1].type, 'input_image');
  assert.equal(out.apiUsed, 'responses');
  assert.equal(out.usedSearch, true);
  assert.equal(out.sourcesCount, 2);
  assert.match(out.replyText, /参考来源/);
  assert.match(out.replyText, /https:\/\/a\.example/);
});

test('dispatchToOpenAi auto-falls back from /responses 404 to /chat/completions', async () => {
  const cfg = createDefaultConfig();
  cfg.backends.openai.apiKey = 'sk-test';
  cfg.backends.openai.apiMode = 'auto';
  cfg.backends.openai.webSearch = true;

  const urls = [];
  const out = await dispatchToOpenAi({
    config: cfg,
    session: { openaiHistory: [] },
    msg: { text: 'hi' },
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.endsWith('/responses')) return jsonRes({ error: { message: 'Not found' } }, 404);
      return jsonRes({ choices: [{ message: { content: 'fallback ok' } }] });
    },
  });

  assert.deepEqual(urls, [
    'https://api.openai.com/v1/responses',
    'https://api.openai.com/v1/chat/completions',
  ]);
  assert.equal(out.apiUsed, 'chat');
  assert.equal(out.usedSearch, false);
  assert.equal(out.replyText, 'fallback ok');
});

test('local Ollama works without API key while remote missing key / 401 / 429 fail clearly', async () => {
  const localCfg = createDefaultConfig();
  localCfg.backends.openai.baseUrl = 'http://localhost:11434/v1';
  assert.equal(isOpenAiConfigured(localCfg), true);

  let sentHeaders;
  const localOut = await dispatchToOpenAi({
    config: localCfg,
    session: {},
    msg: { text: 'hi local' },
    fetchImpl: async (_url, opts) => {
      sentHeaders = opts.headers;
      return jsonRes({ choices: [{ message: { content: 'local hi' } }] });
    },
  });
  assert.equal(sentHeaders.Authorization, undefined);
  assert.equal(localOut.replyText, 'local hi');

  const noKeyCfg = createDefaultConfig();
  assert.equal(isOpenAiConfigured(noKeyCfg), false);
  await assert.rejects(
    () => dispatchToOpenAi({ config: noKeyCfg, session: {}, msg: { text: 'hi' } }),
    (err) => err instanceof OpenAiApiError && /API Key/.test(err.message),
  );

  const keyedCfg = createDefaultConfig();
  keyedCfg.backends.openai.apiKey = 'sk-bad';
  await assert.rejects(
    () => dispatchToOpenAi({
      config: keyedCfg,
      session: {},
      msg: { text: 'hi' },
      fetchImpl: async () => jsonRes({ error: { message: 'Invalid key' } }, 401),
    }),
    (err) => err instanceof OpenAiApiError && err.status === 401,
  );

  await assert.rejects(
    () => dispatchToOpenAi({
      config: keyedCfg,
      session: {},
      msg: { text: 'hi' },
      fetchImpl: async () => jsonRes({ error: { message: 'Rate limited' } }, 429),
    }),
    (err) => err instanceof OpenAiApiError && err.status === 429,
  );
});
