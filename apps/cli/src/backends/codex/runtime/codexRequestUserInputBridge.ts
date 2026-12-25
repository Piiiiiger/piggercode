type LoggerSubset = {
  debug: (message: string, ...args: unknown[]) => void;
};

type PermissionDecision =
  | 'approved'
  | 'approved_for_session'
  | 'approved_execpolicy_amendment'
  | 'denied'
  | 'abort';

function decisionToToolApprovalChoice(decision: PermissionDecision): string {
  switch (decision) {
    case 'approved_for_session':
      return 'Approve this Session';
    case 'approved_execpolicy_amendment':
    case 'approved':
      return 'Approve Once';
    case 'denied':
      return 'Deny';
    case 'abort':
      return 'Cancel';
  }
}

function resolveToolApprovalQuestionOptions(questions: unknown): string[] {
  if (!Array.isArray(questions)) return [];
  const approvalQuestion = questions.find((q) => {
    const id = (q as any)?.id;
    return typeof id === 'string' && id.startsWith('mcp_tool_call_approval_');
  }) as any ?? questions.find((q) => Array.isArray((q as any)?.options)) as any;
  const options = approvalQuestion?.options;
  if (!Array.isArray(options)) return [];
  return options
    .map((opt) => (typeof opt?.label === 'string' ? opt.label : ''))
    .map((label) => label.trim())
    .filter((label) => label.length > 0);
}

export function resolveApprovalChoiceLabel(params: { decision: PermissionDecision; questions: unknown; logger: LoggerSubset }): string | null {
  const options = resolveToolApprovalQuestionOptions(params.questions);
  if (options.length === 0) return null;

  const preferred = decisionToToolApprovalChoice(params.decision);
  const direct = options.find((label) => label === preferred);
  if (direct) return direct;

  const pickFirstMatch = (re: RegExp): string | null => options.find((label) => re.test(label)) ?? null;

  if (params.decision === 'denied') {
    return pickFirstMatch(/\bdeny\b|\breject\b|\bdecline\b/i) ?? options[options.length - 1]!;
  }
  if (params.decision === 'abort') {
    return pickFirstMatch(/\bcancel\b|\babort\b|\bstop\b/i) ?? options[options.length - 1]!;
  }

  const approve =
    pickFirstMatch(/\bapprove\b/i) ??
    pickFirstMatch(/\ballow\b/i) ??
    options[0]!;

  params.logger.debug('[Codex] request_user_input approval choice label did not match expected option; falling back', {
    decision: params.decision,
    preferred,
    resolved: approve,
    options,
  });
  return approve;
}
