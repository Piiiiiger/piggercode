import { describe, expect, it } from 'vitest';

import { createCodexRolloutFileIdentity } from './codexRolloutFileIdentity';

describe('createCodexRolloutFileIdentity', () => {
    it('preserves the v1 file identity vector shared by live and direct rollout readers', () => {
        expect(createCodexRolloutFileIdentity({ dev: 123, ino: 456 })).toBe(
            '0d8511bde1b89ad8cbcb5ab7e9043f194ef495b9321d249d483cd9b131037ed3',
        );
    });
});
