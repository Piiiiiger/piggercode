import {
  buildBackendTargetKey,
  type BackendTargetRefV1,
} from '@piggercode/protocol';
import type { AgentId } from '@piggercode/agents';
import { resolvePermissionModeGroupForAgent } from '@piggercode/agents';

import type { PermissionMode } from '@/api/types';
import { normalizePermissionModeToIntent } from '@/agent/runtime/permission/permissionModeCanonical';

function clampPermissionModeForAgent(agentId: AgentId, mode: PermissionMode): PermissionMode {
  const group = resolvePermissionModeGroupForAgent(agentId);
  if (group === 'codexLike' && mode === 'plan') {
    // Fail closed: codex-like providers do not support plan as a permission mode.
    return 'read-only';
  }
  return mode;
}

export function normalizePermissionModeForAgentStart(opts: { agentId: AgentId; value: unknown }): PermissionMode | null {
  const normalized = normalizePermissionModeToIntent(opts.value);
  if (!normalized) return null;
  return clampPermissionModeForAgent(opts.agentId, normalized);
}

export function resolveAccountDefaultPermissionModeFromAccountSettings(opts: {
  agentId: AgentId;
  backendTarget?: BackendTargetRefV1;
  accountSettings: unknown;
}): PermissionMode | null {
  const settings = opts.accountSettings;
  const record =
    settings && typeof settings === 'object' && !Array.isArray(settings) ? (settings as Record<string, unknown>) : null;
  const rawMap = record?.sessionDefaultPermissionModeByTargetKey;
  const map =
    rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) ? (rawMap as Record<string, unknown>) : null;

  const preferredTarget = opts.backendTarget
    ?? ({ kind: 'builtInAgent', agentId: opts.agentId } as const satisfies BackendTargetRefV1);
  const candidate = map?.[buildBackendTargetKey(preferredTarget)]
    ?? map?.[buildBackendTargetKey({ kind: 'builtInAgent', agentId: opts.agentId })];
  return normalizePermissionModeForAgentStart({ agentId: opts.agentId, value: candidate });
}
