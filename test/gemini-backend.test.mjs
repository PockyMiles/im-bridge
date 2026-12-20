import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  dispatchToGemini,
  extractReplyAndSources,
  GeminiApiError,
  resolveGeminiModel,
} from '../src/backends/gemini.mjs';
import { createDefaultConfig } from '../src/core/config.mjs';

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-bridge-gemini-'));
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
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

test('resolveGeminiModel maps short aliases and passes explicit IDs through', () => {
  assert.equal(resolveGeminiModel('flash'), 'gemini-2.5-flash');
  assert.equal(resolveGeminiModel('pro'), 'gemini-2.5-pro');
  assert.equal(resolveGeminiModel('flash_lite'), 'gemini-2.5-flash-lite');
  assert.equal(resolveGeminiModel('gemini-3-flash'), 'gemini-3-flash');
  assert.equal(resolveGeminiModel('', 'gemini-2.5-pro'), 'gemini-2.5-pro');
});

test('extractReplyAndSources skips thought parts and appends up to 3 unique web sources', () => {
  const res = extractReplyAndSources({
    candidates: [
      {
        content: {
          parts: [
            { text: 'internal reasoning', thought: true },
            { text: 'Final answer.' },
          ],
        },
        groundingMetadata: {
          groundingChunks: [
            { web: { title: 'Site A', uri: 'https://a.example' } },
            { web: { title: 'Site A dup', uri: 'https://a.example' } },
            { web: { title: 'Site B', uri: 'https://b.example' } },
            { web: { title: 'Site C', uri: 'https://c.example' } },
            { web: { title: 'Site D', uri: 'https://d.example' } },
          ],
        },
      },
    ],
  });
  assert.equal(res.rawText, 'Final answer.');
  assert.equal(res.sources.length, 3);
  assert.match(res.replyText, /参考来源/);
  assert.match(res.replyText, /https:\/\/a\.example/);
  assert.doesNotMatch(res.replyText, /https:\/\/d\.example/);
});

test('dispatchToGemini sends x-goog-api-key, google_search tool, inline_data, text files, and trims history without base64', async () => {
  const cfg = createDefaultConfig();
  cfg.backends.gemini.apiKey = 'AIza-test-key';
  cfg.backends.gemini.maxHistoryTurns = 2;

  const imgPath = path.join(tmpDir, 'pic.png');
  const txtPath = path.join(tmpDir, 'notes.txt');
  fs.writeFileSync(imgPath, Buffer.from('fake-png-bytes'));
  fs.writeFileSync(txtPath, 'important text file content', 'utf8');

  let receivedUrl = '';
  let receivedHeaders = {};
  let receivedBody = null;

  const fetchImpl = async (url, opts) => {
    receivedUrl = url;
    receivedHeaders = opts.headers;
    receivedBody = JSON.parse(opts.body);
    return jsonRes({
      candidates: [
        {
          content: { parts: [{ text: 'I see a PNG and your notes.' }] },
          groundingMetadata: {
            groundingChunks: [{ web: { title: 'Example', uri: 'https://example.com' } }],
          },
        },
      ],
    });
  };

  const priorHistory = [
    { role: 'user', parts: [{ text: 'turn1' }] },
    { role: 'model', parts: [{ text: 'reply1' }] },
    { role: 'user', parts: [{ text: 'turn2' }] },
    { role: 'model', parts: [{ text: 'reply2' }] },
  ];

  const out = await dispatchToGemini({
    config: cfg,
    session: { geminiModel: 'pro', googleSearch: true, geminiHistory: priorHistory },
    msg: {
      text: 'Analyze these files',
      attachments: [
        { path: imgPath, fileName: 'pic.png', kind: 'image' },
        { path: txtPath, fileName: 'notes.txt', kind: 'file' },
      ],
    },
    fetchImpl,
  });

  assert.match(receivedUrl, /\/v1beta\/models\/gemini-2\.5-pro:generateContent$/);
  assert.equal(receivedHeaders['x-goog-api-key'], 'AIza-test-key');
  assert.deepEqual(receivedBody.tools, [{ google_search: {} }]);
  assert.ok(receivedBody.system_instruction?.parts?.[0]?.text);

  const lastUserParts = receivedBody.contents[receivedBody.contents.length - 1].parts;
  assert.equal(lastUserParts[0].text, 'Analyze these files');
  assert.equal(lastUserParts[1].inline_data.mime_type, 'image/png');
  assert.equal(lastUserParts[1].inline_data.data, Buffer.from('fake-png-bytes').toString('base64'));
  assert.match(lastUserParts[2].text, /important text file content/);

  assert.match(out.replyText, /I see a PNG and your notes\./);
  assert.match(out.replyText, /https:\/\/example\.com/);
  assert.equal(out.model, 'gemini-2.5-pro');
  assert.equal(out.usedSearch, true);
  assert.equal(out.sourcesCount, 1);

  // History trimmed to maxHistoryTurns=2 (4 entries), starting with 'user', no base64 persisted
  assert.equal(out.nextHistory.length, 4);
  assert.equal(out.nextHistory[0].role, 'user');
  const serializedHistory = JSON.stringify(out.nextHistory);
  assert.doesNotMatch(serializedHistory, /inline_data/);
  assert.match(serializedHistory, /\[Attachment: pic\.png \(image\/png\)\]/);
  assert.match(serializedHistory, /\[Attachment: notes\.txt\]/);
});

test('dispatchToGemini omits tools when googleSearch is false and reports missing key / HTTP 401 / 429', async () => {
  const noKeyCfg = createDefaultConfig();
  await assert.rejects(
    () => dispatchToGemini({ config: noKeyCfg, session: {}, msg: { text: 'hi' } }),
    (err) => err instanceof GeminiApiError && /API Key/.test(err.message),
  );

  const cfg = createDefaultConfig();
  cfg.backends.gemini.apiKey = 'AIza-test';

  let sentBody;
  await dispatchToGemini({
    config: cfg,
    session: { googleSearch: false },
    msg: { text: 'hi' },
    fetchImpl: async (_url, opts) => {
      sentBody = JSON.parse(opts.body);
      return jsonRes({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
    },
  });
  assert.equal(sentBody.tools, undefined);

  await assert.rejects(
    () => dispatchToGemini({
      config: cfg,
      session: {},
      msg: { text: 'hi' },
      fetchImpl: async () => jsonRes({ error: { message: 'API key not valid' } }, 401),
    }),
    (err) => err instanceof GeminiApiError && err.status === 401,
  );

  await assert.rejects(
    () => dispatchToGemini({
      config: cfg,
      session: {},
      msg: { text: 'hi' },
      fetchImpl: async () => jsonRes({ error: { message: 'Quota exceeded' } }, 429),
    }),
    (err) => err instanceof GeminiApiError && err.status === 429,
  );
});
