import { createInterface } from 'node:readline';

import { readGitSummary } from './gitInfo';
import { type CodexStatusPayload, type CodexUiElement, renderCodexUiTree } from './renderPanel';
import { type ProviderSpendSnapshot, scanProviderSpend } from './transcriptSpend';

export const CODEX_STATUSLINE_RESOURCE_URI = 'ui://piggercode/statusline';

const STATUSLINE_TOOL_DESCRIPTOR = {
  name: 'statusline',
  title: 'PiggerCode status panel',
  description: 'Unified context, quota, spend, model, and branch footer for Codex.',
  inputSchema: { type: 'object', properties: {} },
  _meta: {
    'openai/ui': {
      entrypoints: [{ type: 'statusline', resourceUri: CODEX_STATUSLINE_RESOURCE_URI }],
    },
  },
} as const;

export function handleCodexStatuslineRpc(
  method: string,
  params: Record<string, unknown>,
  render: (state: CodexStatusPayload) => CodexUiElement | null,
): unknown {
  if (method === 'initialize') {
    return {
      protocolVersion: '2025-06-18',
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: 'piggercode-statusline', version: '1.0.0' },
    };
  }
  if (method === 'ping') {
    return {};
  }
  if (method === 'tools/list') {
    return { tools: [STATUSLINE_TOOL_DESCRIPTOR] };
  }
  if (method === 'tools/call') {
    if (params.name !== STATUSLINE_TOOL_DESCRIPTOR.name) {
      throw new Error('Unknown tool name');
    }
    return {
      content: [{ type: 'text', text: `Statusline resource: ${CODEX_STATUSLINE_RESOURCE_URI}` }],
    };
  }
  if (method === 'resources/list') {
    return {
      resources: [{ name: 'footer', uri: CODEX_STATUSLINE_RESOURCE_URI, mimeType: 'application/json' }],
    };
  }
  if (method === 'resources/templates/list') {
    return { resourceTemplates: [] };
  }
  if (method === 'resources/read') {
    if (params.uri !== CODEX_STATUSLINE_RESOURCE_URI) {
      throw new Error('Unknown resource URI');
    }
    const meta = (params._meta as Record<string, unknown> | undefined) ?? {};
    const state = (meta['com.openai/codex-statusline-state'] as CodexStatusPayload | undefined) ?? {};
    const tree = render(state);
    return {
      contents: [
        {
          uri: CODEX_STATUSLINE_RESOURCE_URI,
          mimeType: 'application/json',
          text: JSON.stringify(tree),
        },
      ],
    };
  }
  const err = new Error(`Method not found: ${method}`) as Error & { rpcCode?: number };
  err.rpcCode = -32601;
  throw err;
}

const SPEND_REFRESH_INTERVAL_MS = 10_000;
const SPEND_PARTIAL_RETRY_MS = 700;
const CODEX_READ_SCAN_BUDGET_MS = 350;
const GIT_REFRESH_INTERVAL_MS = 5_000;

export async function runCodexStatuslineMcpStdioServer(): Promise<void> {
  let cachedSpend: ProviderSpendSnapshot | null = null;
  let lastSpendAt = 0;
  let cachedGitCwd = '';
  let cachedGitAt = 0;
  let cachedGit: ReturnType<typeof readGitSummary> = null;

  // Warm the initial spend slice immediately after MCP spawn so the first resources/read stays fast.
  setImmediate(() => {
    try {
      cachedSpend = scanProviderSpend({ provider: 'codex', budgetMs: 450 });
      lastSpendAt = Date.now();
    } catch {
      // Fall back cleanly to on-demand scan in renderLive.
    }
  });

  const renderLive = (state: CodexStatusPayload): CodexUiElement => {
    const now = new Date();
    const nowMs = now.getTime();
    const threadId = state.thread?.id ?? '';
    const refreshInterval = cachedSpend?.complete ? SPEND_REFRESH_INTERVAL_MS : SPEND_PARTIAL_RETRY_MS;
    if (!cachedSpend || nowMs - lastSpendAt >= refreshInterval) {
      cachedSpend = scanProviderSpend({
        provider: 'codex',
        priorityConversationId: threadId || null,
        budgetMs: CODEX_READ_SCAN_BUDGET_MS,
        now,
      });
      lastSpendAt = nowMs;
    }
    const cwd = state.thread?.workspace?.cwd ?? '';
    if (cwd !== cachedGitCwd || nowMs - cachedGitAt >= GIT_REFRESH_INTERVAL_MS) {
      cachedGit = readGitSummary(cwd, { timeoutMs: 120 });
      cachedGitCwd = cwd;
      cachedGitAt = nowMs;
    }
    const sessionUsd = threadId ? (cachedSpend.sessionUsdByConversation[threadId] ?? 0) : 0;

    return renderCodexUiTree(state, {
      spend: {
        fiveHourUsd: cachedSpend.fiveHourUsd,
        sevenDayUsd: cachedSpend.sevenDayUsd,
        monthUsd: cachedSpend.monthUsd,
        allUsd: cachedSpend.allUsd,
        sessionUsd,
      },
      git: cachedGit,
      now,
    });
  };

  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let req: Record<string, unknown>;
    try {
      req = JSON.parse(line) as Record<string, unknown>;
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      continue;
    }
    if (!('id' in req)) {
      // JSON-RPC notifications (e.g. notifications/initialized) require no response.
      continue;
    }
    const id = req.id ?? null;
    const method = typeof req.method === 'string' ? req.method : '';
    const params = (req.params as Record<string, unknown> | undefined) ?? {};
    if (!method) {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid request' } })}\n`);
      continue;
    }
    try {
      const result = handleCodexStatuslineRpc(method, params, renderLive);
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
    } catch (error) {
      const code = (error as { rpcCode?: number })?.rpcCode ?? -32602;
      const message = error instanceof Error ? error.message : 'Internal error';
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
    }
  }
}
