import { describe, expect, it, vi } from 'vitest';

import {
    buildNewSessionLaunchRouteParams,
    replaceNewSessionRouteParams,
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

describe('replaceNewSessionRouteParams', () => {
    it('keeps the choices already in the address and drops params of other pages', () => {
        const replace = vi.fn();

        replaceNewSessionRouteParams({
            navigation: {
                getState: () => ({
                    index: 1,
                    routes: [
                        { params: { id: 's1' } },
                        {
                            params: {
                                dataId: 'draft-1',
                                draftId: '8e0a5dd1-b1df-43dd-b51e-b7787b30362e',
                                draftOrigin: 'ordinary',
                                machineId: 'm1',
                                spawnServerId: 'server-a',
                                unrelated: 'drop-me',
                            },
                        },
                    ],
                }),
            },
            router: { replace },
            routeParams: { spawnServerId: 'server-b' },
        });

        expect(replace).toHaveBeenCalledWith({
            pathname: '/new',
            params: {
                dataId: 'draft-1',
                draftId: '8e0a5dd1-b1df-43dd-b51e-b7787b30362e',
                draftOrigin: 'ordinary',
                machineId: 'm1',
                spawnServerId: 'server-b',
            },
        });
    });

    it('opens the page with the new choice alone when the navigation state is not known yet', () => {
        const replace = vi.fn();

        replaceNewSessionRouteParams({
            navigation: { getState: () => undefined },
            router: { replace },
            routeParams: { spawnServerId: 'server-b' },
        });

        expect(replace).toHaveBeenCalledWith({ pathname: '/new', params: { spawnServerId: 'server-b' } });
    });
});
