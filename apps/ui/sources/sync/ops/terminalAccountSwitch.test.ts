import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope', () => ({
    sessionRpcWithPreferredSessionScope: rpc.call,
}));

import { assignAgySessionAccount } from './agyAccountSwitch';
import { assignTerminalSessionAccount } from './terminalAccountSwitch';

describe('choosing another account for a running session', () => {
    beforeEach(() => rpc.call.mockReset());

    const session = { sessionId: 's1', active: true } as const;
    const choices = {
        claude: () => assignTerminalSessionAccount({
            ...session,
            agentId: 'claude',
            assignment: { v: 1, mode: 'profile', serviceId: 'anthropic-compatible', profileId: 'other', assignedAtMs: 1 },
        }),
        agy: () => assignAgySessionAccount({ ...session, assignment: { v: 1, mode: 'account', accountId: 'a', assignedAtMs: 1 } }),
    };

    it.each([
        [{ ok: true }, 'done'],
        // A later choice stands already.
        [{ ok: false, reason: 'stale_assignment' }, 'done'],
        [{ ok: false, reason: 'not_supported' }, 'unsupported'],
        // The machine cannot read this kind of account.
        [{ ok: false, reason: 'invalid_request' }, 'unsupported'],
        ['garbage', 'failed'],
    ])('reads the answer %j as %s', async (answer, expected) => {
        for (const choose of Object.values(choices)) {
            rpc.call.mockResolvedValueOnce(answer);
            await expect(choose()).resolves.toBe(expected);
        }
    });
});
