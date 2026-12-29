import { describe, expect, it, vi } from 'vitest';

import { reportSessionScmOperation } from './reporting';

describe('reportSessionScmOperation', () => {
    it('appends an entry to the operation log of the session', () => {
        const appendSessionProjectScmOperation = vi.fn();

        reportSessionScmOperation({
            state: { appendSessionProjectScmOperation },
            sessionId: 'session-1',
            operation: 'stage',
            status: 'failed',
            path: 'src/secret.ts',
            detail: 'fatal',
            now: 123,
        });

        expect(appendSessionProjectScmOperation).toHaveBeenCalledWith('session-1', {
            operation: 'stage',
            status: 'failed',
            path: 'src/secret.ts',
            detail: 'fatal',
            timestamp: 123,
        });
    });
});
