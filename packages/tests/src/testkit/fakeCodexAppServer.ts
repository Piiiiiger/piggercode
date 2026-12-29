import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

type AppServerRequest = Readonly<{ method: string; params: Record<string, unknown> | null }>;

/** The review of the stand-in. */
export const FAKE_CODEX_REVIEW = {
  summary: 'Native Codex review completed.',
  overviewMarkdown: 'Native Codex review completed.\n\nFull review comments:\n\n- The counter is never reset - src/counter.ts:12-14',
  findings: [{
    id: 'fake-native-review-finding',
    title: 'The counter is never reset',
    severity: 'medium',
    category: 'correctness',
    summary: 'The second run starts with the count of the first.',
    filePath: 'src/counter.ts',
    startLine: 12,
    endLine: 14,
  }],
  questions: [],
  assumptions: [],
};

function programSource(requestLog: string): string {
  return `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const review = ${JSON.stringify(JSON.stringify(FAKE_CODEX_REVIEW))};
const answers = {
  initialize: { serverInfo: { name: 'fake-codex-app-server', version: '0.0.0' } },
  'config/read': { config: {} },
  'collaborationMode/list': [{ name: 'Default', mode: 'default', reasoning_effort: null }],
  'model/list': [{ id: 'gpt-5.4', displayName: 'GPT-5.4', isDefault: true }],
  'account/read': { account: { email: 'codex@example.test', planType: 'pro' } },
  'account/rateLimits/read': { plan_type: 'pro' },
};
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');

// Codex tells the text of a review twice: at the end of the review mode and as the message of the turn.
function runReview({ id, params }) {
  const turn = { id: 'review-turn-1' };
  send({ id, result: { turn, reviewThreadId: params.threadId } });
  for (const item of [
    { id: 'entered-1', type: 'enteredReviewMode', review: 'custom review' },
    { id: 'exited-1', type: 'exitedReviewMode', review },
    { id: 'message-1', type: 'agentMessage', text: review },
  ]) {
    send({ method: 'item/started', params: { threadId: params.threadId, turnId: turn.id, item } });
    send({ method: 'item/completed', params: { threadId: params.threadId, turnId: turn.id, item } });
  }
  send({ method: 'turn/completed', params: { threadId: params.threadId, turn } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params = null } = JSON.parse(line);
  appendFileSync(${JSON.stringify(requestLog)}, JSON.stringify({ method, params }) + '\\n');
  if (id === undefined) continue;
  if (method === 'review/start') runReview({ id, params });
  // A run that only looks goes on only when Codex confirms the permissions it was given.
  else if (method === 'thread/start') send({ id, result: { threadId: 'thread-1', model: 'gpt-5.4', activePermissionProfile: { id: params.permissions } } });
  else if (answers[method]) send({ id, result: answers[method] });
  else send({ id, error: { code: -32601, message: 'method not found' } });
}
`;
}

/** A Codex app server that can do one thing, a review, and writes down what it was asked. */
export async function writeFakeCodexAppServer(folder: string): Promise<Readonly<{
  path: string;
  requests: () => Promise<AppServerRequest[]>;
}>> {
  const path = join(folder, 'fake-codex-app-server.mjs');
  const requestLog = join(folder, 'fake-codex-app-server.requests.jsonl');
  await writeFile(path, programSource(requestLog), { mode: 0o755 });
  return {
    path,
    requests: async () => (await readFile(requestLog, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AppServerRequest),
  };
}
