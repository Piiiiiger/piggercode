import { getActionSpec, type ActionContextualDefaults, type ActionId } from '@piggercode/protocol';
import { z } from 'zod';

export type SessionBoundActionToolContext = Readonly<{
  defaultSessionId?: string | null;
}>;

function normalizeContextValue(value: string | null | undefined): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized || null;
}

function isInputRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasUsableExplicitValue(value: unknown): boolean {
  return typeof value !== 'string' || value.trim().length > 0;
}

function getContextualDefaults(actionId: string): ActionContextualDefaults {
  try {
    return getActionSpec(actionId as ActionId).contextualDefaults ?? {};
  } catch {
    return {};
  }
}

export function bindContextualActionToolInput(params: Readonly<{
  actionId: string;
  input: unknown;
  context: SessionBoundActionToolContext;
}>): unknown {
  if (!isInputRecord(params.input)) return params.input;

  if (!getContextualDefaults(params.actionId).sessionId) return params.input;
  if (Object.prototype.hasOwnProperty.call(params.input, 'sessionId') && hasUsableExplicitValue(params.input.sessionId)) {
    return params.input;
  }
  const sessionId = normalizeContextValue(params.context.defaultSessionId);
  return sessionId ? { ...params.input, sessionId } : params.input;
}

export function projectContextualActionToolInputSchema(params: Readonly<{
  actionId: string | null | undefined;
  inputSchema: unknown;
  context: SessionBoundActionToolContext;
}>): unknown {
  if (!params.actionId || !(params.inputSchema instanceof z.ZodObject)) return params.inputSchema;

  const sessionId = (params.inputSchema.shape as Record<string, z.ZodTypeAny>).sessionId;
  if (!sessionId || !getContextualDefaults(params.actionId).sessionId) return params.inputSchema;
  return normalizeContextValue(params.context.defaultSessionId)
    ? params.inputSchema.safeExtend({ sessionId: sessionId.optional() })
    : params.inputSchema;
}
