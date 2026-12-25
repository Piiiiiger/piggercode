import { SPAWN_SESSION_ERROR_CODES } from '@piggercode/protocol';
import { expect, it, vi } from 'vitest';

import { createMachineFixture, createSessionFixture } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

import { reopenSessionAsTerminal } from './openSessionAsTerminal';

const alertSpy = vi.hoisted(() => vi.fn());
const resumeSession = vi.hoisted(() => vi.fn());
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert: alertSpy } }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/sync/ops/sessions', () => ({ resumeSession, sessionStopWithServerScope: vi.fn() }));

it('says why a stopped session does not open again', async () => {
    const machine = createMachineFixture({ id: 'm1', active: true });
    const session = createSessionFixture({
        id: 's1',
        active: false,
        metadata: { path: '/repo', host: 'server', machineId: 'm1', flavor: 'claude', claudeSessionId: 'claude-1' },
    });
    storage.setState({ sessions: { s1: session }, machines: { m1: machine } } as never);
    resumeSession.mockResolvedValue({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'The previous session runtime is still shutting down.',
        errorDetail: { kind: 'failure_reason', failureReason: { code: 'session_still_closing' } },
    });

    expect(await reopenSessionAsTerminal({ sessionId: 's1', serverId: null })).toBe(false);
    expect(alertSpy).toHaveBeenLastCalledWith('common.error', 'newSession.startFailed\n\nfailureReasons.session_still_closing');
});
