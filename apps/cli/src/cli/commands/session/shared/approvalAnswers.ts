import { isActionEnabledByEnv } from '@/settings/actionsSettings';

/** Whether approval requests can be answered with commands: the account's action settings can turn that off. */
export function areApprovalsAnsweredHere(): boolean {
  return isActionEnabledByEnv('approval.request.decide', { surface: 'cli' });
}

export const APPROVALS_NOT_ANSWERED_HERE =
  'Approval requests cannot be answered from the command line: "Answer approval request" is turned off for it in the app, under Settings → Actions.';
