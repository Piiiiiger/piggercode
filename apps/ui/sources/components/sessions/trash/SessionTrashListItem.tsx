import * as React from 'react';
import { useRouter } from 'expo-router';

import { SessionListFootRow } from '@/components/sessions/shell/SessionListFootRow';
import { useSessionTrashCount } from '@/sync/domains/session/trash/sessionTrashStore';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';

/** The trash (回收站) entry at the bottom of the sidebar session list; it shows how many sessions are in it. */
export const SessionTrashListItem = React.memo(function SessionTrashListItem() {
    const router = useRouter();
    const count = useSessionTrashCount();

    React.useEffect(() => {
        fireAndForget(sync.refreshTrashedSessions(), { tag: 'SessionTrashListItem.refresh' });
    }, []);

    return (
        <SessionListFootRow
            testID="session-list-trash"
            title={t('sessionTrash.title')}
            icon="trash"
            count={count}
            onPress={() => router.push('/session/trash')}
        />
    );
});
