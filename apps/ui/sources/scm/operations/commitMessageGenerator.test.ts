import { RPC_ERROR_MESSAGES } from '@piggercode/protocol/rpc';
import { describe, expect, it, vi } from 'vitest';

import { t } from '@/text';

const sessionEphemeralTaskRunMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/ops/sessionEphemeralTasks', () => ({
    sessionEphemeralTaskRun: sessionEphemeralTaskRunMock,
}));

describe('commitMessageGenerator', () => {
    it('calls scm.commit_message via sessionEphemeralTaskRun with scope paths and no patches', async () => {
        sessionEphemeralTaskRunMock.mockResolvedValue({
            ok: true,
            result: { message: 'feat: update stuff' },
        });

        const { generateScmCommitMessage } = await import('./commitMessageGenerator');
        const res = await generateScmCommitMessage({
            sessionId: 'sess_1',
            backendId: 'claude',
            instructions: 'use conventional commits',
            scopePaths: ['a.txt', 'b.txt'],
        });

        expect(res.ok).toBe(true);
        if (res.ok) {
            expect(res.message).toBe('feat: update stuff');
        }

        expect(sessionEphemeralTaskRunMock).toHaveBeenCalledWith(
            'sess_1',
            {
                kind: 'scm.commit_message',
                sessionId: 'sess_1',
                input: {
                    backendId: 'claude',
                    instructions: 'use conventional commits',
                    scope: { kind: 'paths', include: ['a.txt', 'b.txt'] },
                },
                permissionMode: 'no_tools',
            },
        );

        const call = sessionEphemeralTaskRunMock.mock.calls[0]?.[1];
        expect(call?.input?.patches).toBeUndefined();
    });

    it('says that no message was written and below it why', async () => {
        const { generateScmCommitMessage } = await import('./commitMessageGenerator');

        for (const [error, why] of [
            [{ code: 'failed', message: 'The model is overloaded.' }, 'The model is overloaded.'],
            [RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE, t('errors.daemonUnavailableBody')],
        ] as const) {
            sessionEphemeralTaskRunMock.mockResolvedValueOnce({ ok: false, error });
            expect(await generateScmCommitMessage({ sessionId: 'sess_1', backendId: 'claude' })).toEqual({
                ok: false,
                error: `${t('files.commitMessageEditor.generateFailed')}\n\n${why}`,
            });
        }
    });
});
