import { cmd } from '@piggercode/cli-common/output';
import chalk from 'chalk';

import { printJsonEnvelope } from '@/cli/output/jsonEnvelope';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';

import { APPROVALS_NOT_ANSWERED_HERE, areApprovalsAnsweredHere } from './approvalAnswers';

export type ApprovalRequestCreatedResult = Readonly<{
  kind: 'approval_request_created';
  artifactId: string;
}>;

export function isApprovalRequestCreatedResult(value: unknown): value is ApprovalRequestCreatedResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return record.kind === 'approval_request_created'
    && typeof record.artifactId === 'string'
    && record.artifactId.trim().length > 0;
}

export async function tryHandleApprovalRequestCreated(params: Readonly<{
  envelopeKind: string;
  json: boolean;
  result: unknown;
}>): Promise<boolean> {
  if (!isApprovalRequestCreatedResult(params.result)) {
    return false;
  }

  if (params.json) {
    await printJsonEnvelope({ ok: true, kind: params.envelopeKind, data: params.result });
    return true;
  }

  const { artifactId } = params.result;
  console.log(chalk.green('✓'), `approval requested: ${artifactId}`);
  if (!isInteractiveTerminal()) {
    // An agent runs this: it asked, so it is not told how to approve.
    console.log('  The user decides. The request is in the inbox of the app.');
  } else if (areApprovalsAnsweredHere()) {
    console.log(`  ${cmd(`piggercode session approve ${artifactId}`)}`);
    console.log(`  ${cmd(`piggercode session reject ${artifactId}`)}`);
  } else {
    console.log(`  ${APPROVALS_NOT_ANSWERED_HERE}`);
  }
  return true;
}
