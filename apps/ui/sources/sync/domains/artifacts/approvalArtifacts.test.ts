import { describe, expect, it } from 'vitest';

import type { DecryptedArtifact } from './artifactTypes';
import { collectOpenApprovalSessionIds } from './approvalArtifacts';

function artifact(
    id: string,
    header: NonNullable<DecryptedArtifact['header']>,
    body?: unknown,
): DecryptedArtifact {
    return {
        id,
        header,
        title: header.title ?? null,
        sessions: header.sessions,
        draft: header.draft,
        body: typeof body === 'undefined' ? undefined : JSON.stringify(body),
        headerVersion: 1,
        bodyVersion: typeof body === 'undefined' ? undefined : 1,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        isDecrypted: true,
    };
}

function approvalBody(sessionId: string, actionId = 'session.list') {
    return {
        v: 1,
        status: 'open',
        createdAtMs: 1,
        updatedAtMs: 1,
        createdBy: { surface: 'session_agent', sessionId },
        requestedSurface: 'session_agent',
        actionId,
        actionArgs: {},
        summary: 'List sessions',
    };
}

describe('collectOpenApprovalSessionIds', () => {
    it('collects server-scoped identities for currently open approval artifacts when serverId is available', () => {
        const ids = collectOpenApprovalSessionIds([
            artifact('header-session', {
                v: 1,
                kind: 'approval_request.v1',
                title: 'Approve',
                approvalStatus: 'open',
                sessionId: 's1',
                serverId: 'server-a',
                actionId: 'session.list',
                approvalSummary: 'List sessions',
            }),
            artifact('body-session', {
                v: 1,
                kind: 'approval_request.v1',
                title: 'Approve',
                approvalStatus: 'open',
            }, {
                ...approvalBody('s2'),
                serverId: 'server-b',
            }),
            artifact('fallback-session', {
                v: 1,
                kind: 'approval_request.v1',
                title: 'Approve',
                approvalStatus: 'open',
                sessionId: 's4',
                actionId: 'session.list',
                approvalSummary: 'List sessions',
            }),
            artifact('closed', {
                v: 1,
                kind: 'approval_request.v1',
                title: 'Approve',
                approvalStatus: 'rejected',
                sessionId: 's3',
                actionId: 'session.list',
                approvalSummary: 'List sessions',
            }),
        ]);

        expect([...ids].sort()).toEqual(['s4', 'server-a:s1', 'server-b:s2']);
    });

    it('keeps a request for an action this version no longer has among the others', () => {
        const open = { v: 1, kind: 'approval_request.v1', title: 'Approve', approvalStatus: 'open' } as const;
        const ids = collectOpenApprovalSessionIds([
            artifact('deleted-action', open, approvalBody('s1', 'voice_agent.start')),
            artifact('known-action', open, approvalBody('s2')),
        ]);

        expect([...ids].sort()).toEqual(['s1', 's2']);
    });
});
