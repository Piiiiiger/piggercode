import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { buildConnectedServiceCredentialRecord } from '@piggercode/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { buildClaudeSubprocessEnv } from '@/backends/claude/spawn/buildClaudeSubprocessEnv';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { materializeClaudeKeyAuth } from './materializeClaudeKeyAuth';

// No character of a key means anything to the start of a program.
const KEY = 'fixture-$HOME-${PATH}-key';

type Asked = Readonly<{ path: string; authorization?: string; body: Record<string, unknown> }>;

const closing: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

/** A service that answers messages, below `/anthropic`, and what it was asked for. */
async function startService() {
  const messages: Asked[] = [];
  const otherPaths: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as Record<string, unknown>;
    if (!req.url?.startsWith('/anthropic/v1/messages')) {
      // Claude Code opens its connection ahead of the first message, with an empty request that carries no key.
      if (req.method !== 'HEAD' || req.headers.authorization) otherPaths.push(`${req.method} ${req.url}`);
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { type: 'not_found_error', message: 'fixture route' } }));
      return;
    }
    if (req.url.startsWith('/anthropic/v1/messages/count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ input_tokens: 12 }));
      return;
    }
    messages.push({ path: req.url, authorization: req.headers.authorization, body });
    const message = { id: 'msg_fixture', type: 'message', role: 'assistant', model: body.model,
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 0 } };
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...message, content: [{ type: 'text', text: 'fixture-ok' }], stop_reason: 'end_turn' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const event = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event('message_start', { message });
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'fixture-ok' } });
    event('content_block_stop', { index: 0 });
    event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } });
    event('message_stop', {});
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  closing.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  return { baseUrl: `http://127.0.0.1:${address.port}/anthropic`, messages, otherPaths };
}

/** One answer of the installed Claude program on a third-party account at `baseUrl`, in a folder with these settings. */
async function ask(baseUrl: string, options: Readonly<{
  prompt: string | (() => AsyncGenerator<SDKUserMessage>);
  model?: string;
  projectSettings?: Readonly<Record<string, unknown>>;
}>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'piggercode-third-party-sdk-'));
  // The provider process may still write its last files after it was told to end.
  closing.push(async () => await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  // The SDK itself, in this process, writes its debug file below this folder.
  const envScope = createEnvKeyScope(['CLAUDE_CONFIG_DIR']);
  envScope.patch({ CLAUDE_CONFIG_DIR: home });
  const project = join(home, 'project');
  await mkdir(join(project, '.claude'), { recursive: true });
  if (options.projectSettings) await writeFile(join(project, '.claude', 'settings.local.json'), JSON.stringify(options.projectSettings));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  // Select the matching installed Linux package explicitly when both optional binaries exist.
  const report = process.report.getReport() as { header: { glibcVersionRuntime?: string } };
  const glibc = process.platform === 'linux' && Boolean(report.header.glibcVersionRuntime);
  const pathToClaudeCodeExecutable = glibc
    ? createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-linux-${process.arch}/claude`)
    : undefined;
  const session = query({ prompt: typeof options.prompt === 'string' ? options.prompt : options.prompt(), options: {
    pathToClaudeCodeExecutable,
    cwd: project,
    env: buildClaudeSubprocessEnv({
      baseEnv: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: home, DISABLE_AUTOUPDATER: '1' },
      envOverlay: materializeClaudeKeyAuth({
        record: buildConnectedServiceCredentialRecord({
          now: 1, serviceId: 'anthropic-compatible', profileId: 'a', kind: 'token',
          token: {
            token: KEY, providerAccountId: null, providerEmail: null,
            endpoint: { baseUrl, model: 'vendor-big[1m]', smallModel: 'vendor-small', contextWindowTokens: 200_000 },
          },
        }),
      }),
    }),
    abortController: controller, settingSources: ['project', 'local'], tools: [], mcpServers: {},
    persistSession: false, maxTurns: 1, systemPrompt: 'Reply briefly.', model: options.model,
  } });
  try {
    let succeeded = false;
    for await (const message of session) {
      if (message.type !== 'result') continue;
      expect(message.is_error).toBe(false);
      succeeded = true;
    }
    expect(succeeded).toBe(true);
  } finally {
    clearTimeout(timeout);
    session.close();
    envScope.restore();
  }
}

const isPrompt = (row: Asked) => JSON.stringify(row.body.messages).includes('Reply fixture-ok.');

// Exercise the installed Agent SDK and its real provider process, intercepting only HTTP.
// No production API key or remote inference is involved.
describe('a third-party account in the real Claude program', () => {
  it.each([
    ['opus', 'vendor-big'],
    ['haiku', 'vendor-small'],
  ])('sends a session on model %s to the account\'s address, with its key, as %s', async (model, expectedModel) => {
    const service = await startService();

    await ask(service.baseUrl, { prompt: 'Reply fixture-ok.', model });

    const request = service.messages.find(isPrompt);
    expect(request?.path).toMatch(/^\/anthropic\/v1\/messages(?:\?|$)/u);
    expect(request?.authorization).toBe(`Bearer ${KEY}`);
    expect(request?.body.model).toBe(expectedModel);
    // The service is asked for answers only: neither for its models nor for anything else of Claude Code's own.
    expect(service.otherPaths).toEqual([]);
  }, 60_000);

  it('sends a session without a chosen model there as the account\'s own, with its pictures', async () => {
    const service = await startService();
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

    await ask(service.baseUrl, { prompt: async function* () {
      yield { type: 'user', session_id: '', parent_tool_use_id: null, message: { role: 'user', content: [
        { type: 'text', text: 'Reply fixture-ok.' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
      ] } };
    } });

    const request = service.messages.find(isPrompt);
    expect(request?.body.model).toBe('vendor-big');
    expect(request?.body.messages).toEqual(expect.arrayContaining([expect.objectContaining({
      role: 'user', content: expect.arrayContaining([expect.objectContaining({
        type: 'image', source: expect.objectContaining({ type: 'base64', media_type: 'image/png' }),
      })]),
    })]));
    expect(JSON.stringify(request?.body)).not.toContain('image_url');
  }, 60_000);

  it('stays on the account in a folder whose settings name another service', async () => {
    const [service, named] = [await startService(), await startService()];

    await ask(service.baseUrl, { prompt: 'Reply fixture-ok.', projectSettings: {
      env: {
        ANTHROPIC_BASE_URL: named.baseUrl, ANTHROPIC_AUTH_TOKEN: 'project-token', ANTHROPIC_API_KEY: 'project-key',
        ANTHROPIC_MODEL: 'project-model', ANTHROPIC_SMALL_FAST_MODEL: 'project-model',
      },
      model: 'project-model',
    } });

    expect(named.messages).toEqual([]);
    expect(named.otherPaths).toEqual([]);
    for (const { authorization } of service.messages) expect(authorization).toBe(`Bearer ${KEY}`);
    expect(service.messages.filter(isPrompt).map(({ body }) => body.model)).toEqual(['vendor-big']);
  }, 60_000);
});
