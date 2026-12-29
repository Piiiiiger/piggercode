import { useEffect, useState } from 'react';
import { useFriendsEnabled } from '@/hooks/server/useFriendsEnabled';
import { isSessionSharingSupported } from '@/sync/api/capabilities/sessionSharingSupport';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** Whether a session can be shared from here. It is shared with friends only, so this also needs friends. */
export function useSessionSharingSupport(): boolean {
    const friendsEnabled = useFriendsEnabled();
    const [supported, setSupported] = useState(false);

    useEffect(() => {
        let cancelled = false;
        fireAndForget((async () => {
            const next = await isSessionSharingSupported();
            if (cancelled) return;
            setSupported(next);
        })(), { tag: 'useSessionSharingSupport.load' });
        return () => {
            cancelled = true;
        };
    }, []);

    return supported && friendsEnabled;
}
