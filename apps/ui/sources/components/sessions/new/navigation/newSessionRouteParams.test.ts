import { describe, expect, it } from 'vitest';

import {
    buildNewSessionLaunchRouteParams,
} from '@/components/sessions/new/navigation/newSessionRouteParams';

describe('buildNewSessionLaunchRouteParams', () => {
    it('carries the explicit draft identity with every seeded launch selection', () => {
        expect(buildNewSessionLaunchRouteParams({
            draftId: '8e0a5dd1-b1df-43dd-b51e-b7787b30362e',
            machineId: 'machine-1',
            directory: '/repo',
            worktree: 'new',
            targetServerId: 'server-2',
        })).toEqual({
            draftId: '8e0a5dd1-b1df-43dd-b51e-b7787b30362e',
            machineId: 'machine-1',
            directory: '/repo',
            worktree: 'new',
            spawnServerId: 'server-2',
        });
    });
});
