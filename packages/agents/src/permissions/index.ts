import { PERMISSION_INTENTS, type PermissionIntent, type PermissionMode } from '../types.js';
import type { AgentId } from '../types.js';
import { parseSessionPermissionModeAlias } from '@piggercode/protocol';

export function isPermissionIntent(value: unknown): value is PermissionIntent {
    return typeof value === 'string' && (PERMISSION_INTENTS as readonly string[]).includes(value);
}

export type PermissionModeGroupId = 'claude' | 'codexLike';
export type ProviderNativePermissionMode = PermissionMode | 'auto' | 'dontAsk';

export function normalizePermissionModeForGroup(mode: PermissionMode, group: PermissionModeGroupId): PermissionMode {
    if (group === 'claude') {
        switch (mode) {
            case 'acceptEdits':
                return 'safe-yolo';
            case 'bypassPermissions':
                return 'yolo';
            case 'plan':
            case 'read-only':
                return 'read-only';
            default:
                return mode;
        }
    }

    switch (mode) {
        case 'acceptEdits':
            return 'safe-yolo';
        case 'bypassPermissions':
            return 'yolo';
        default:
            return mode;
    }
}

export function resolvePermissionModeGroupForAgent(agentId: AgentId): PermissionModeGroupId {
    return agentId === 'claude' ? 'claude' : 'codexLike';
}

export function normalizePermissionModeForAgent(params: { agentId: AgentId; mode: PermissionMode }): PermissionMode {
    return normalizePermissionModeForGroup(params.mode, resolvePermissionModeGroupForAgent(params.agentId));
}

export function resolveProviderNativePermissionModeForAgent(params: {
    agentId: AgentId;
    mode: PermissionMode;
}): ProviderNativePermissionMode {
    const normalized = normalizePermissionModeForAgent(params);
    if (params.agentId !== 'claude') return normalized;

    switch (normalized) {
        case 'yolo':
            return 'bypassPermissions';
        case 'safe-yolo':
            return 'auto';
        case 'read-only':
            return 'dontAsk';
        default:
            return normalized;
    }
}

/**
 * Parse a user-provided permission mode token into a canonical PermissionMode.
 *
 * This accepts common aliases so users can reuse the same vocabulary across providers.
 * The returned value is always a canonical PermissionMode, suitable for persistence.
 */
export function parsePermissionModeAlias(raw: string): PermissionMode | null {
    return parseSessionPermissionModeAlias(raw);
}

/**
 * Parse a user-provided token into a provider-agnostic PermissionIntent.
 *
 * This accepts:
 * - canonical intents (default, read-only, safe-yolo, yolo, plan)
 * - common aliases (readonly, ro, full-access, etc.)
 * - legacy provider tokens (acceptEdits, bypassPermissions) as aliases
 *
 * The return value is always an intent suitable for persistence.
 */
export function parsePermissionIntentAlias(raw: string): PermissionIntent | null {
    const parsed = parsePermissionModeAlias(raw);
    if (!parsed) return null;

    switch (parsed) {
        case 'acceptEdits':
            return 'safe-yolo';
        case 'bypassPermissions':
            return 'yolo';
        default:
            return isPermissionIntent(parsed) ? parsed : null;
    }
}
