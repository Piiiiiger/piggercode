export type ElicitationAction = 'accept' | 'decline' | 'cancel';

export type ExecpolicyAmendmentDecision = {
    approved_execpolicy_amendment: {
        proposed_execpolicy_amendment: string[];
    };
};

export type ReviewDecision =
    | 'approved'
    | 'approved_for_session'
    | 'denied'
    | 'abort'
    | ExecpolicyAmendmentDecision;

export function getCodexElicitationToolCallId(params: Record<string, unknown>): string | undefined {
    const callId = params.codex_call_id;
    if (typeof callId === 'string') {
        return callId;
    }

    const mcpToolCallId = params.codex_mcp_tool_call_id;
    if (typeof mcpToolCallId === 'string') {
        return mcpToolCallId;
    }

    return undefined;
}

export function getCodexEventToolCallId(msg: Record<string, unknown>): string | undefined {
    const callId = msg.call_id ?? msg.codex_call_id;
    if (typeof callId === 'string') {
        return callId;
    }

    const mcpToolCallId = msg.mcp_tool_call_id ?? msg.codex_mcp_tool_call_id;
    if (typeof mcpToolCallId === 'string') {
        return mcpToolCallId;
    }

    return undefined;
}

export function isExecpolicyAmendmentDecision(
    decision: ReviewDecision
): decision is ExecpolicyAmendmentDecision {
    return typeof decision === 'object'
        && decision !== null
        && 'approved_execpolicy_amendment' in decision;
}
