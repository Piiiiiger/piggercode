import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createEncryptedRpcTestClient } from './encryptedRpc.testkit';
import { registerSessionHandlers } from './registerSessionHandlers';

/** Apps up to 0.4.6 ask this before they start a launch profile, and show the answer where one is edited. */
describe('preview-env', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('says which variables are set on this computer and never what is in them', async () => {
        vi.stubEnv('PREVIEW_ADDRESS', 'https://gateway.example');
        vi.stubEnv('PREVIEW_KEY', 'sk-of-this-computer');
        vi.stubEnv('PREVIEW_EMPTY', '');
        vi.stubEnv('PIGGERCODE_ENV_PREVIEW_SECRETS', 'full');
        const { call } = createEncryptedRpcTestClient({
            scopePrefix: 'machine-test',
            encryptionKey: new Uint8Array(32).fill(7),
            logger: () => undefined,
            registerHandlers: (manager) => registerSessionHandlers(manager, process.cwd()),
        });

        const answer = await call(RPC_METHODS.PREVIEW_ENV, {
            keys: ['PREVIEW_ADDRESS', 'PREVIEW_KEY', 'PREVIEW_EMPTY', 'PREVIEW_MISSING', 'PREVIEW_OF_THE_PROFILE', 'toString'],
            extraEnv: { PREVIEW_OF_THE_PROFILE: '${PREVIEW_KEY}' },
            sensitiveKeys: ['PREVIEW_KEY'],
        });

        expect(answer).toEqual({
            policy: 'none',
            values: {
                PREVIEW_ADDRESS: { value: '***', isSet: true, display: 'redacted' },
                PREVIEW_KEY: { value: '***', isSet: true, display: 'redacted' },
                // A profile's fallback stands in for an empty variable as it does for a missing one.
                PREVIEW_EMPTY: { value: null, isSet: false, display: 'unset' },
                PREVIEW_MISSING: { value: null, isSet: false, display: 'unset' },
                PREVIEW_OF_THE_PROFILE: { value: '***', isSet: true, display: 'redacted' },
                toString: { value: null, isSet: false, display: 'unset' },
            },
        });
    });
});
