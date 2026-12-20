export function buildConnectMenu({ config, session = null, connected = true } = {}) {
  const effectiveBackend = session?.backend || config?.defaultBackend || 'antigravity';
  let backendLabel = 'Antigravity';
  let model = session?.model || process.env.IM_BRIDGE_DEFAULT_MODEL || config?.defaultModel || 'flash';
  if (effectiveBackend === 'codex') {
    backendLabel = 'Codex';
    model = session?.codexModel || config?.backends?.codex?.model || 'CLI 默认';
  } else if (effectiveBackend === 'openai') {
    backendLabel = 'OpenAI';
    model = session?.openaiModel || config?.backends?.openai?.model || 'gpt-4o-mini';
  }

  const header = connected
    ? '🤖 WeChat Bridge 已连接'
    : '📋 WeChat Bridge 使用菜单';

  return [
    header,
    `当前后端：${backendLabel}（模型：${model}）`,
    '',
    '常用指令：',
    '• /menu 或 /help — 显示本菜单',
    '• /status — 查看当前后端、模型与会话状态',
    '• /new — 开启全新对话（清空上下文）',
    '• /model <名称> — 切换模型（如 flash / pro / gpt-4o）',
    '• /backend antigravity — 切回本机 Antigravity',
    '• /backend codex — 切换至本机 Codex Agent',
    '• /backend openai — 切换至 OpenAI / 兼容 API',
    '• /search on | off — 开关 OpenAI 联网搜索',
    '',
    '使用方法：',
    '• 直接发送文字、图片或文件即可开始对话',
    '• 复杂本机任务 / 代码操作推荐使用 Antigravity 或 Codex',
    '• 轻量问答 / 多模态 / 自定义接口可切换至 OpenAI',
  ].join('\n');
}
