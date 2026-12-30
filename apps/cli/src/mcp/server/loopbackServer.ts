import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

import { logger } from '@/ui/logger';

/**
 * A server on this machine's own address, for a program PiggerCode started here. Every program on the machine reaches
 * it, so what it answers to is a secret in the path (`createPathSecret`, `isPathSecret`).
 */
export async function startLoopbackServer(
  answer: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): Promise<Readonly<{ origin: string; server: Server }>> {
  const server = createServer((req, res) => void answer(req, res));
  const origin = await new Promise<string>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
  return { origin, server };
}

export const createPathSecret = (): string => randomBytes(32).toString('hex');

/** Compared in a time that says nothing about where the two differ. */
export function isPathSecret(given: string, secret: string): boolean {
  const [left, right] = [Buffer.from(given, 'utf8'), Buffer.from(secret, 'utf8')];
  return left.length === right.length && timingSafeEqual(left, right);
}

export function requestPath(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  } catch {
    return '';
  }
}

export function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

/** Aborts once the caller is gone before it had its answer. */
export function callerGoneSignal(req: IncomingMessage, res: ServerResponse): AbortSignal {
  const gone = new AbortController();
  req.once('aborted', () => gone.abort());
  res.once('close', () => {
    if (!res.writableEnded) gone.abort();
  });
  return gone.signal;
}

/** Answers one request of an MCP client with `mcp`, made for this request alone: nothing is kept between two requests. */
export async function answerMcpRequest(mcp: McpServer, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await transport.close().catch(() => undefined);
    await Promise.resolve(mcp.close()).catch(() => undefined);
  };
  res.once('close', () => void cleanup());

  try {
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  } catch (error) {
    logger.debug('[MCP] A request on this machine could not be answered', error);
    sendJson(res, 500, { error: 'internal_mcp_error' });
    await cleanup();
  }
}
