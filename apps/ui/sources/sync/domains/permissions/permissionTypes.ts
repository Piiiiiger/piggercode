import type { PermissionMode, PermissionModeGroupId as SharedPermissionModeGroupId } from '@piggercode/agents';
import { PERMISSION_MODES } from '@piggercode/agents';
import { parsePermissionIntentAlias } from '@piggercode/agents';

export type { PermissionMode } from '@piggercode/agents';

// We keep the user-facing intents consistent across agents. Providers that cannot enforce
// certain intents (e.g. Claude "read-only") are handled via effective-policy mapping.
export const CLAUDE_PERMISSION_MODES = ['default', 'read-only', 'safe-yolo', 'yolo'] as const;
export const CODEX_LIKE_PERMISSION_MODES = ['default', 'read-only', 'safe-yolo', 'yolo'] as const;

export type PermissionModeGroupId = SharedPermissionModeGroupId;

export function isPermissionMode(value: unknown): value is PermissionMode {
    return typeof value === 'string' && (PERMISSION_MODES as readonly string[]).includes(value);
}

export function normalizePermissionModeForGroup(mode: PermissionMode, group: PermissionModeGroupId): PermissionMode {
    const normalized = (parsePermissionIntentAlias(mode) ?? 'default') as PermissionMode;

    // Legacy mapping: "plan" is now an agent behavior mode, not a permission strictness choice.
    // Treat it as read-only at the permission layer.
    if (normalized === 'plan') return 'read-only';

    if (group === 'codexLike') {
        return (CODEX_LIKE_PERMISSION_MODES as readonly string[]).includes(normalized)
            ? normalized
            : 'default';
    }

    return (CLAUDE_PERMISSION_MODES as readonly string[]).includes(normalized)
        ? normalized
        : 'default';
}

export function normalizeProfileDefaultPermissionMode(mode: PermissionMode | null | undefined): PermissionMode {
    if (!mode) return 'default';
    return mode;
}

// NOTE: Model IDs can be provider-defined (especially for ACP agents advertising models dynamically).
// Keep the runtime representation flexible and validate known models separately where needed.
export type ModelMode = string;

export function isModelMode(value: unknown): value is ModelMode {
    return typeof value === 'string' && value.trim().length > 0;
}
