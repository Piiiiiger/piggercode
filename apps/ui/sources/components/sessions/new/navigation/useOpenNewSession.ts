import * as React from 'react';
import { useRouter } from 'expo-router';

import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
    shouldForceFreshNewSessionEntryFromPressEvent,
    useResolveNewSessionOrdinaryEntryRoute,
} from './newSessionOrdinaryEntryRoute';

/** What every plain "new session" button does. Holding Ctrl (Cmd on a Mac) starts from an empty draft. */
export function useOpenNewSession(): (pressEvent?: unknown) => void {
    const router = useRouter();
    const resolveRoute = useResolveNewSessionOrdinaryEntryRoute();
    return React.useCallback((pressEvent) => {
        const { draftId, draftOrigin } = resolveRoute({
            forceFresh: shouldForceFreshNewSessionEntryFromPressEvent(pressEvent),
        });
        const result = runGuardedNavigation(() => router.push({
            pathname: '/new',
            params: { draftId, draftOrigin },
        }));
        if (result !== true) fireAndForget(result, { tag: 'useOpenNewSession' });
    }, [resolveRoute, router]);
}
