import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

import {
  AuditAckInputV1Schema,
  AuditBriefV1Schema,
  AuditImportanceTierSchema,
  AuditPrimaryReplyItemInputV1Schema,
  AuditReplyInputV1Schema,
  AuditStartInputV1Schema,
  AuditStatusInputV1Schema,
  AuditWaitInputV1Schema,
  AUDIT_WAIT_MAX_TIMEOUT_SECONDS,
} from '@piggercode/protocol';
import { logger } from '@/ui/logger';

import type { AuditCoordinatorResponse, AuditDiscussionService } from './AuditDiscussionService';

export type SessionAuditEndpoints = Readonly<{
  childEpoch: number;
  mcpUrl: string;
  httpAuditUrl: string;
}>;

export type SessionAuditLocalServer = Readonly<{
  origin: string;
  getCurrentEndpoints: () => SessionAuditEndpoints;
  rotateChildEpoch: () => SessionAuditEndpoints;
  stop: () => Promise<void>;
}>;

const FENCE_PATH_REGEX = /^\/(mcp|audit)\/(\d+)\/([0-9a-f]{64})(?:\/([a-z_]+))?\/?$/u;

function constantTimeHexEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const maxBytes = 512 * 1024;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new Error('Request body exceeds maximum size');
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

function toMcpToolResult(result: AuditCoordinatorResponse) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(result),
      },
    ],
  };
}

function createAuditMcpServerForRequest(
  service: AuditDiscussionService,
  requestDisconnectSignal: AbortSignal,
): McpServer {
  const mcp = new McpServer(
    {
      name: 'piggercode-audit',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  mcp.registerTool(
    'audit_start',
    {
      description:
        'Start an adversarial multi-model read-only audit discussion for the current proposal or diff (classify task importance via tier="standard"|"high"; returns status="disabled" immediately when session audit mode is off).',
      inputSchema: {
        requestId: z.string().min(1).max(200),
        tier: AuditImportanceTierSchema.optional(),
        brief: AuditBriefV1Schema,
      },
    },
    async (args) => {
      const parsed = AuditStartInputV1Schema.parse(args);
      return toMcpToolResult(await service.start(parsed));
    },
  );

  mcp.registerTool(
    'audit_wait',
    {
      description:
        'Wait up to timeoutSeconds (<= 45) for the audit discussion ledger revision to advance past afterRevision.',
      inputSchema: {
        discussionId: z.string().min(1).max(200),
        afterRevision: z.number().int().min(0),
        timeoutSeconds: z.number().min(1).max(AUDIT_WAIT_MAX_TIMEOUT_SECONDS).optional(),
      },
    },
    async (args) => {
      const parsed = AuditWaitInputV1Schema.parse(args);
      return toMcpToolResult(await service.wait(parsed, { signal: requestDisconnectSignal }));
    },
  );

  mcp.registerTool(
    'audit_reply',
    {
      description:
        'Submit Primary rebuttal/revisions for all open blocker/major points (revise, defend with workspace evidenceRefs, or ask_user).',
      inputSchema: {
        discussionId: z.string().min(1).max(200),
        replyId: z.string().min(1).max(200),
        expectedRevision: z.number().int().min(1),
        deltaSummary: z.string().min(1).max(32_000),
        items: z.array(AuditPrimaryReplyItemInputV1Schema).min(1).max(100),
      },
    },
    async (args) => {
      const parsed = AuditReplyInputV1Schema.parse(args);
      return toMcpToolResult(await service.reply(parsed));
    },
  );

  mcp.registerTool(
    'audit_status',
    {
      description: 'Read-only inspection of the current or specified audit discussion ledger.',
      inputSchema: {
        discussionId: z.string().min(1).max(200).optional(),
      },
    },
    async (args) => {
      const parsed = AuditStatusInputV1Schema.parse(args ?? {});
      return toMcpToolResult(service.status(parsed));
    },
  );

  mcp.registerTool(
    'audit_ack',
    {
      description:
        'Explicitly acknowledge an immutable human finalDirective by matching directiveRevision before proceeding or starting a new discussion.',
      inputSchema: {
        discussionId: z.string().min(1).max(200),
        ackId: z.string().min(1).max(200),
        directiveRevision: z.number().int().min(1),
      },
    },
    async (args) => {
      const parsed = AuditAckInputV1Schema.parse(args);
      return toMcpToolResult(await service.ack(parsed));
    },
  );

  return mcp;
}

export async function startSessionAuditLocalServer(params: Readonly<{
  getService: () => AuditDiscussionService | null;
}>): Promise<SessionAuditLocalServer> {
  let activeChildEpoch = 1;
  let activeSecretToken = randomBytes(32).toString('hex');
  let origin = '';

  const buildEndpoints = (): SessionAuditEndpoints => ({
    childEpoch: activeChildEpoch,
    mcpUrl: `${origin}/mcp/${activeChildEpoch}/${activeSecretToken}`,
    httpAuditUrl: `${origin}/audit/${activeChildEpoch}/${activeSecretToken}`,
  });

  const server = createServer(async (req, res) => {
    const rawPathname = (() => {
      try {
        return new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      } catch {
        return '';
      }
    })();

    const match = FENCE_PATH_REGEX.exec(rawPathname);
    if (!match) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }

    const [, surface, epochStr, token, op] = match;
    const epoch = Number.parseInt(epochStr ?? '', 10);
    if (epoch !== activeChildEpoch || !token || !constantTimeHexEquals(token, activeSecretToken)) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }

    const service = params.getService();
    if (!service) {
      sendJson(res, 503, { error: 'audit_service_not_ready' });
      return;
    }

    const disconnectController = new AbortController();
    const markDisconnected = () => disconnectController.abort();
    req.once('aborted', markDisconnected);
    res.once('close', () => {
      if (!res.writableEnded) {
        markDisconnected();
      }
    });

    if (surface === 'audit') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        let result: AuditCoordinatorResponse;
        switch (op) {
          case 'start':
            result = await service.start(AuditStartInputV1Schema.parse(body));
            break;
          case 'wait':
            result = await service.wait(AuditWaitInputV1Schema.parse(body), {
              signal: disconnectController.signal,
            });
            break;
          case 'reply':
            result = await service.reply(AuditReplyInputV1Schema.parse(body));
            break;
          case 'status':
            result = service.status(AuditStatusInputV1Schema.parse(body ?? {}));
            break;
          case 'ack':
            result = await service.ack(AuditAckInputV1Schema.parse(body));
            break;
          default:
            sendJson(res, 404, { error: `unknown_audit_op:${op ?? ''}` });
            return;
        }
        sendJson(res, 200, { ok: true, data: result });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    // `surface === 'mcp'` — Stateless Streamable HTTP MCP transport
    const mcp = createAuditMcpServerForRequest(service, disconnectController.signal);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      await transport.close().catch(() => undefined);
      await Promise.resolve(mcp.close()).catch(() => undefined);
    };

    res.once('close', () => {
      void cleanup();
    });

    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      logger.debug('[audit-mcp] Error handling MCP request', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_mcp_error' });
      }
      await cleanup();
    }
  });

  origin = await new Promise<string>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });

  let stopped = false;

  return {
    origin,
    getCurrentEndpoints: buildEndpoints,
    rotateChildEpoch: () => {
      activeChildEpoch += 1;
      activeSecretToken = randomBytes(32).toString('hex');
      return buildEndpoints();
    },
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
