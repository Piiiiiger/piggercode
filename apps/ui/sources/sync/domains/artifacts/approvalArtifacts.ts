import { ApprovalRequestV1Schema, type ApprovalRequestV1 } from '@piggercode/protocol';

import type { DecryptedArtifact } from './artifactTypes';
import { normalizeSessionListKeyParts } from '../session/listing/sessionListKeyNormalization';

/** The canonical admission decision for approval artifacts shown by Inbox. */
export function isOpenApprovalInboxArtifact(artifact: DecryptedArtifact): boolean {
    return artifact.header?.kind === 'approval_request.v1'
        && artifact.header.approvalStatus === 'open';
}

function readString(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function addNormalizedSessionId(ids: Set<string>, value: unknown): void {
    const sessionId = readString(value);
    if (sessionId) ids.add(sessionId);
}

function collectSessionIdsFromUnknownArray(ids: Set<string>, value: unknown): void {
    if (!Array.isArray(value)) return;
    for (const entry of value) {
        addNormalizedSessionId(ids, entry);
    }
}

/** The whole request, when the artifact was loaded with its body. */
export function readApprovalRequest(artifact: DecryptedArtifact): ApprovalRequestV1 | null {
    if (typeof artifact.body !== 'string') return null;

    try {
        const parsed = JSON.parse(artifact.body);
        const result = ApprovalRequestV1Schema.safeParse(parsed);
        return result.success ? result.data : null;
    } catch {
        return null;
    }
}

function collectApprovalLinkedSessionIds(
    artifact: DecryptedArtifact,
    approval?: ApprovalRequestV1 | null,
): Set<string> {
    const ids = new Set<string>();
    addNormalizedSessionId(ids, artifact.header?.sessionId);
    collectSessionIdsFromUnknownArray(ids, artifact.sessions);
    collectSessionIdsFromUnknownArray(ids, artifact.header?.sessions);
    addNormalizedSessionId(ids, approval?.createdBy.sessionId);
    return ids;
}

export function readApprovalServerId(
    artifact: DecryptedArtifact,
    approval?: ApprovalRequestV1 | null,
): string {
    return readString(approval?.serverId) || readString(artifact.header?.serverId);
}

function buildOpenApprovalSessionIdentity(sessionId: string, serverId: string): string {
    return normalizeSessionListKeyParts(serverId, sessionId).sessionKey ?? sessionId;
}

export function collectOpenApprovalSessionIds(
    artifacts: readonly DecryptedArtifact[],
): ReadonlySet<string> {
    const ids = new Set<string>();

    for (const artifact of artifacts) {
        if (!isOpenApprovalInboxArtifact(artifact)) continue;

        const approval = readApprovalRequest(artifact);
        if (artifact.body != null && approval?.status !== 'open') continue;
        const serverId = readApprovalServerId(artifact, approval);

        for (const sessionId of collectApprovalLinkedSessionIds(artifact, approval)) {
            ids.add(buildOpenApprovalSessionIdentity(sessionId, serverId));
        }
    }

    return ids;
}
