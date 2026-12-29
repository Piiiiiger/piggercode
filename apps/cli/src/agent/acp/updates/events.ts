import type { HandlerContext, HandlerResult, SessionUpdate } from './types';
import {
  ProviderSessionTitleSchema,
  ProviderSessionUpdatedAtSchema,
} from '@piggercode/protocol';

function hasOwn(record: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function extractThinkingText(payload: unknown): string | null {
  if (typeof payload === 'string') {
    return payload.trim().length > 0 ? payload : null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const textCandidate = record.text ?? record.message ?? record.content;
  if (typeof textCandidate !== 'string') return null;
  return textCandidate.trim().length > 0 ? textCandidate : null;
}

export function handleAvailableCommandsUpdate(
  update: SessionUpdate,
  ctx: HandlerContext,
): HandlerResult {
  const commands = Array.isArray(update.availableCommands) ? update.availableCommands : null;
  if (!commands) return { handled: false };
  ctx.emit({
    type: 'event',
    name: 'available_commands_update',
    payload: { availableCommands: commands },
  });
  return { handled: true };
}

export function readCurrentModeId(update: SessionUpdate): string | null {
  return typeof update.currentModeId === 'string'
    && update.currentModeId.trim().length > 0
    && update.currentModeId.length <= 256
    ? update.currentModeId
    : null;
}

export function handleCurrentModeUpdate(
  update: SessionUpdate,
  ctx: HandlerContext,
): HandlerResult {
  const modeId = readCurrentModeId(update);
  if (!modeId) return { handled: false };
  ctx.emit({
    type: 'event',
    name: 'current_mode_update',
    payload: { currentModeId: modeId },
  });
  return { handled: true };
}

export function handleSessionInfoUpdate(
  update: SessionUpdate,
  ctx: HandlerContext,
): HandlerResult {
  const payload: { title?: string | null; updatedAt?: string | null } = {};

  if (hasOwn(update, 'title')) {
    if (update.title === null) {
      payload.title = null;
    } else if (typeof update.title === 'string') {
      const parsed = ProviderSessionTitleSchema.safeParse(update.title);
      if (parsed.success) payload.title = parsed.data;
    }
  }

  if (hasOwn(update, 'updatedAt')) {
    if (update.updatedAt === null) {
      payload.updatedAt = null;
    } else if (typeof update.updatedAt === 'string') {
      const parsed = ProviderSessionUpdatedAtSchema.safeParse(update.updatedAt);
      if (parsed.success) payload.updatedAt = parsed.data;
    }
  }

  if (Object.keys(payload).length > 0) {
    ctx.emit({ type: 'event', name: 'session_info_update', payload });
  }
  return { handled: true };
}

/**
 * Handle explicit thinking field.
 */
export function handleThinkingUpdate(
  update: SessionUpdate,
  ctx: HandlerContext,
): HandlerResult {
  const text = extractThinkingText(update.thinking);
  if (!text) {
    return { handled: false };
  }

  ctx.emit({
    type: 'event',
    name: 'thinking',
    payload: { text },
  });

  return { handled: true };
}
