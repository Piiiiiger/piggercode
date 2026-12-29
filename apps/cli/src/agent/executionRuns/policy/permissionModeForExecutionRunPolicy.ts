import { parsePermissionIntentAlias } from '@piggercode/agents';

import type { PermissionMode } from '@/api/types';
import { isPermissionMode } from '@/api/types';

/**
 * The permission mode a background run works in. The parser that admits a run as read-only also decides here that it
 * is; a run that plans is one as well, and so is one without tools ({@link isNoToolsExecutionRun}). Of all other words
 * only the policy's own `workspace_write` and the modes themselves are known: with anything else a write is asked about.
 */
export function permissionModeForExecutionRunPolicy(raw: string): PermissionMode {
  const mode = String(raw ?? '').trim().toLowerCase();
  const intent = parsePermissionIntentAlias(mode);
  if (intent === 'read-only' || intent === 'plan') return 'read-only';
  if (mode === 'workspace_write') return 'safe-yolo';
  return isPermissionMode(mode) ? mode : 'default';
}

/** Whether a background run may use no tool at all, in every spelling that admits it. */
export function isNoToolsExecutionRun(raw: string): boolean {
  return String(raw ?? '').toLowerCase().replace(/[\s_-]+/g, '') === 'notools';
}
