import path from 'node:path';
import readline from 'node:readline';
import {
  addAllowlistEntry,
  loadConfig,
  redactConfig,
  removeAllowlistEntry,
} from '../core/config.mjs';
import {
  findLatestSessionForTarget,
  getSession,
  listSessions,
  loadState,
} from '../core/state.mjs';
import { checkDbAccess } from '../channels/imessage/db.mjs';
import { createIMessageSender } from '../channels/imessage/adapter.mjs';
import { createWechatSender } from '../channels/wechat/adapter.mjs';

process.env.IM_BRIDGE_STDIO_MCP = '1';

const SERVER_INFO = {
  name: 'im-bridge',
  version: '0.1.0',
};

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'im_bridge_send_message',
    description:
      'Send a text message and/or local file/image attachment to a WeChat (iLink) or macOS iMessage chat. Provide session_key OR (channel + target).',
    inputSchema: {
      type: 'object',
      properties: {
        channel: {
          type: 'string',
          enum: ['wechat', 'imessage'],
          description: 'Target channel ("wechat" or "imessage"). Optional when session_key is supplied.',
        },
        target: {
          type: 'string',
          description: 'Recipient identifier: WeChat user ID (xxx@im.wechat), iMessage chat GUID, phone number, or email.',
        },
        session_key: {
          type: 'string',
          description: 'Session key from [IM Bridge Inbound | ...], e.g. "wechat:xxx@im.wechat" or "imessage:iMessage;-;+86...".',
        },
        text: {
          type: 'string',
          description: 'Text content to send.',
        },
        file_path: {
          type: 'string',
          description: 'Optional absolute path to a local image or file to upload and send.',
        },
      },
    },
  },
  {
    name: 'im_bridge_list_sessions',
    description: 'List active WeChat and iMessage sessions, mapped Antigravity conversation IDs, and WeChat 24h messaging window status.',
    inputSchema: {
      type: 'object',
      properties: {
        channel: {
          type: 'string',
          enum: ['wechat', 'imessage'],
          description: 'Optional filter by channel.',
        },
      },
    },
  },
  {
    name: 'im_bridge_status',
    description: 'Get IM Bridge configuration summary (redacted), WeChat login state, iMessage chat.db access, and allowlist entries.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'im_bridge_manage_allowlist',
    description: 'List, add, or remove sender allowlist entries for WeChat or iMessage (default-deny).',
    inputSchema: {
      type: 'object',
      required: ['action', 'channel'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'add', 'remove'],
        },
        channel: {
          type: 'string',
          enum: ['wechat', 'imessage'],
        },
        identifier: {
          type: 'string',
          description: 'Sender identifier (WeChat user ID, phone number, or email). Required for add/remove.',
        },
      },
    },
  },
];

const sendWechat = createWechatSender();
const sendIMessage = createIMessageSender();

function textResult(obj, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'im_bridge_send_message': {
      const sessionKey = String(args.session_key || '').trim();
      const session = sessionKey ? getSession(sessionKey) : null;
      const channel = String(args.channel || session?.channel || (sessionKey.includes(':') ? sessionKey.split(':')[0] : '')).trim();
      const target = String(args.target || session?.target || (sessionKey.includes(':') ? sessionKey.slice(sessionKey.indexOf(':') + 1) : '')).trim();
      const text = args.text !== undefined ? String(args.text) : '';
      const filePath = args.file_path ? path.resolve(String(args.file_path)) : '';

      if (channel !== 'wechat' && channel !== 'imessage') {
        return textResult('Error: channel must be "wechat" or "imessage" (or provide a valid session_key).', true);
      }
      if (!target) {
        return textResult('Error: target or valid session_key is required.', true);
      }
      if (!text.trim() && !filePath) {
        return textResult('Error: provide text and/or file_path.', true);
      }

      const resolvedKey = sessionKey || `${channel}:${target}`;
      if (channel === 'wechat') {
        const latestSession = session || findLatestSessionForTarget('wechat', target);
        const contextToken = latestSession?.contextToken || '';
        await sendWechat({ target, sessionKey: resolvedKey, text, filePath, contextToken });
      } else {
        await sendIMessage({ target, sessionKey: resolvedKey, text, filePath });
      }

      return textResult({
        ok: true,
        channel,
        target,
        session_key: resolvedKey,
        sentText: Boolean(text.trim()),
        sentFile: filePath || null,
      });
    }

    case 'im_bridge_list_sessions': {
      const filter = args.channel ? String(args.channel) : '';
      const sessions = listSessions(filter);
      return textResult({ count: sessions.length, sessions });
    }

    case 'im_bridge_status': {
      const cfg = redactConfig(loadConfig());
      const state = loadState();
      const imDb = checkDbAccess();
      return textResult({
        config: cfg,
        wechat: state.wechat,
        imessage: {
          ...state.imessage,
          recent_sent_count: state.imessage.recent_sent.length,
          recent_sent: undefined,
          dbAccess: imDb,
        },
        sessionCount: Object.keys(state.sessions).length,
      });
    }

    case 'im_bridge_manage_allowlist': {
      const action = String(args.action || '');
      const channel = String(args.channel || '');
      if (channel !== 'wechat' && channel !== 'imessage') {
        return textResult('Error: channel must be "wechat" or "imessage".', true);
      }
      if (action === 'list') {
        const cfg = loadConfig();
        return textResult({ channel, allowlist: cfg.channels[channel].allowlist });
      }
      if (action === 'add') {
        if (!args.identifier) return textResult('Error: identifier is required for add.', true);
        return textResult({ channel, ...addAllowlistEntry(channel, args.identifier) });
      }
      if (action === 'remove') {
        if (!args.identifier) return textResult('Error: identifier is required for remove.', true);
        return textResult({ channel, ...removeAllowlistEntry(channel, args.identifier) });
      }
      return textResult(`Error: unknown action "${action}".`, true);
    }

    default:
      return textResult(`Unknown tool: ${name}`, true);
  }
}

function sendJson(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  // Notifications have no id.
  if (id === undefined || id === null) {
    return;
  }

  try {
    switch (method) {
      case 'initialize': {
        const clientVersion = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(clientVersion)
          ? clientVersion
          : SUPPORTED_PROTOCOL_VERSIONS[0];
        sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        });
        break;
      }

      case 'ping': {
        sendJson({ jsonrpc: '2.0', id, result: {} });
        break;
      }

      case 'tools/list': {
        sendJson({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        break;
      }

      case 'tools/call': {
        const result = await handleToolCall(params?.name, params?.arguments);
        sendJson({ jsonrpc: '2.0', id, result });
        break;
      }

      default: {
        sendJson({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
    }
  } catch (err) {
    sendJson({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: err?.message || String(err) },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  handleMessage(msg).catch(() => {});
});
