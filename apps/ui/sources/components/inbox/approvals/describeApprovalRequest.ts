import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { resolveActionTitle } from '@/sync/domains/settings/actionTexts';

/** The session that asked, as the inbox names it. */
export type ApprovalRequestContext = Readonly<{
    sessionTitle: string;
    machineLabel: string | null;
    workspaceName: string | null;
}>;

/** What waits for approval, and where: the action, then the session, its machine and its workspace. */
export function describeApprovalRequest(artifact: DecryptedArtifact, context: ApprovalRequestContext | null | undefined): string[] {
    const actionId = typeof artifact.header?.actionId === 'string' ? artifact.header.actionId.trim() : '';
    return [
        resolveActionTitle(actionId) ?? actionId,
        context?.sessionTitle,
        context?.machineLabel,
        context?.workspaceName,
    ].filter((part): part is string => Boolean(part));
}
