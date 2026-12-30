import type { IncomingMessage } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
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
import {
  answerMcpRequest,
  callerGoneSignal,
  createPathSecret,
  isPathSecret,
  requestPath,
  sendJson,
  startLoopbackServer,
} from '@/mcp/server/loopbackServer';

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
  let activeSecretToken = createPathSecret();

  const buildEndpoints = (): SessionAuditEndpoints => ({
    childEpoch: activeChildEpoch,
    mcpUrl: `${origin}/mcp/${activeChildEpoch}/${activeSecretToken}`,
    httpAuditUrl: `${origin}/audit/${activeChildEpoch}/${activeSecretToken}`,
  });

  const { origin, server } = await startLoopbackServer(async (req, res) => {
    const match = FENCE_PATH_REGEX.exec(requestPath(req));
    if (!match) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }

    const [, surface, epochStr, token, op] = match;
    const epoch = Number.parseInt(epochStr ?? '', 10);
    if (epoch !== activeChildEpoch || !token || !isPathSecret(token, activeSecretToken)) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }

    const service = params.getService();
    if (!service) {
      sendJson(res, 503, { error: 'audit_service_not_ready' });
      return;
    }

    const callerGone = callerGoneSignal(req, res);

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
              signal: callerGone,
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

    await answerMcpRequest(createAuditMcpServerForRequest(service, callerGone), req, res);
  });

  let stopped = false;

  return {
    origin,
    getCurrentEndpoints: buildEndpoints,
    rotateChildEpoch: () => {
      activeChildEpoch += 1;
      activeSecretToken = createPathSecret();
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
