import { isAskUserQuestionToolName } from '@piggercode/protocol';

const OTHER_TOOLS_WITH_CUSTOM_PERMISSION_UI = new Set<string>([
    'ExitPlanMode',
    'exit_plan_mode',
    'AcpHistoryImport',
]);

export type AgentRequestKind = 'permission' | 'user_action';

function normalizeAgentRequestKind(rawKind: unknown): AgentRequestKind | null {
    if (rawKind === 'permission') return 'permission';
    if (rawKind === 'user_action') return 'user_action';
    return null;
}

export function resolveAgentRequestKind(params: Readonly<{ toolName: string; requestKind?: unknown }>): AgentRequestKind {
    const normalized = normalizeAgentRequestKind(params.requestKind);
    if (normalized) return normalized;

    // Back-compat / defensive fallback: older agents may not publish requestKind, so we infer using
    // the existing "custom UI tool" list (these should never render a generic permission prompt).
    if (isAskUserQuestionToolName(params.toolName) || OTHER_TOOLS_WITH_CUSTOM_PERMISSION_UI.has(params.toolName)) {
        return 'user_action';
    }

    return 'permission';
}

export function shouldShowGenericPermissionPromptForRequest(params: Readonly<{ toolName: string; requestKind?: unknown }>): boolean {
    return resolveAgentRequestKind(params) !== 'user_action';
}
