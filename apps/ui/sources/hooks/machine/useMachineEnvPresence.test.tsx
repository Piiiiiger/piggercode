import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderHook } from '@/dev/testkit';

import { useMachineEnvPresence } from './useMachineEnvPresence';

const machinePreviewEnvSpy = vi.hoisted(() => vi.fn());
const REQUIRED_KEYS = ['OPENAI_API_KEY'];

vi.mock('@/sync/ops', () => ({
    machinePreviewEnv: (...args: unknown[]) => machinePreviewEnvSpy(...args),
}));

describe('useMachineEnvPresence', () => {
    beforeEach(() => {
        machinePreviewEnvSpy.mockReset();
        machinePreviewEnvSpy.mockResolvedValue({
            supported: true,
            response: {
                values: {
                    OPENAI_API_KEY: { isSet: true, display: 'set' },
                },
            },
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('asks a machine once and keeps the same machine id of another server apart', async () => {
        const visit = async (serverId: string) => {
            const hook = await renderHook(
                () => useMachineEnvPresence('m1', REQUIRED_KEYS, { ttlMs: 60_000, serverId }),
                { flushOptions: { cycles: 0 } },
            );
            await flushHookEffects();
            const { meta } = hook.getCurrent();
            await hook.unmount();
            return meta;
        };

        await expect(visit('server-a')).resolves.toEqual({ OPENAI_API_KEY: { isSet: true, display: 'set' } });
        await visit('server-b');
        await expect(visit('server-a')).resolves.toEqual({ OPENAI_API_KEY: { isSet: true, display: 'set' } });

        expect(machinePreviewEnvSpy.mock.calls.map(([, , options]) => options)).toEqual([
            { serverId: 'server-a' },
            { serverId: 'server-b' },
        ]);
    });
});
