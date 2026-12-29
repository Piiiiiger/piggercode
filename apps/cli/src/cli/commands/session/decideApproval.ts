import type { ApprovalRequestV1 } from '@piggercode/protocol';
import { cmd, fail } from '@piggercode/cli-common/output';
import chalk from 'chalk';

import { readCommandPositionals } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';
import type { Credentials } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';

import { APPROVALS_NOT_ANSWERED_HERE } from './shared/approvalAnswers';
import { normalizeActionExecuteResult } from './shared/normalizeActionExecuteResult';

function explain(errorCode: string, approvalId: string): string | null {
  switch (errorCode) {
    case 'action_disabled': return APPROVALS_NOT_ANSWERED_HERE;
    case 'approval_not_found': return `No approval request ${approvalId} was found.`;
    case 'approval_not_open': return `Approval request ${approvalId} is already answered or was withdrawn.`;
    default: return null;
  }
}

/** `piggercode session approve|reject`: the user's answer to an action that waits for one. An approved action runs here. */
export async function cmdSessionDecideApproval(
  argv: string[],
  deps: Readonly<{ readCredentialsFn: () => Promise<Credentials | null> }>,
): Promise<void> {
  const json = wantsJson(argv);
  const decision = argv[0] === 'approve' ? 'approve' : 'reject';
  const kind = `session_${decision}`;
  const [approvalId = ''] = readCommandPositionals(argv, { startIndex: 1 });
  if (!approvalId) {
    throw new Error(`Usage: piggercode session ${decision} <approval-id> [--json]`);
  }

  const credentials = await deps.readCredentialsFn();
  if (!credentials) {
    if (json) {
      await printJsonEnvelope({ ok: false, kind, error: { code: 'not_authenticated' } });
      return;
    }
    console.error(fail(`Not signed in. Run ${cmd('piggercode auth login')} first.`));
    process.exit(1);
  }

  const answered = normalizeActionExecuteResult(await createCliActionExecutorFromCredentials({ credentials }).execute(
    'approval.request.decide',
    { artifactId: approvalId, decision },
    { surface: 'cli', defaultSessionId: null },
  ));
  if (!answered.ok) {
    const message = explain(answered.errorCode, approvalId) ?? answered.errorMessage ?? answered.errorCode;
    if (json) {
      await printJsonEnvelope({ ok: false, kind, error: { code: answered.errorCode, message } });
      return;
    }
    throw new Error(message);
  }

  const { status, execution } = answered.data as Pick<ApprovalRequestV1, 'status' | 'execution'>;
  if (json) {
    await printJsonEnvelope({ ok: true, kind, data: {
      approvalId,
      status,
      ...(status === 'failed' ? { error: { code: execution?.errorCode, message: execution?.error } } : {}),
    } });
    return;
  }
  if (status === 'failed') {
    throw new Error(`Approved, but the action failed: ${execution?.error ?? execution?.errorCode}`);
  }
  console.log(chalk.green('✓'), status === 'rejected' ? `rejected ${approvalId}` : `approved ${approvalId}, the action has run`);
}
