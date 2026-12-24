import * as React from 'react';
import { Stack, useLocalSearchParams } from 'expo-router';

import { ProjectMapView } from '@/components/projectMap/ProjectMapView';
import { t } from '@/text';

/** The map takes all the room there is, so its header does too. */
const FULL_WIDTH = { maxWidth: '100%' } as const;

/** The map of a project folder, opened from the session explorer: `/machine/<id>/map?path=…&serverId=…`. */
export default function ProjectMapScreen() {
    const params = useLocalSearchParams<{ id?: string; path?: string; serverId?: string }>();
    const machineId = typeof params.id === 'string' ? params.id : '';
    const folder = typeof params.path === 'string' ? params.path : '';
    const serverId = typeof params.serverId === 'string' && params.serverId.length > 0 ? params.serverId : null;
    const title = t('projectMap.title');
    const screenOptions = React.useMemo(() => ({ title, headerContentStyle: FULL_WIDTH }), [title]);
    return (
        <>
            <Stack.Screen options={screenOptions} />
            <ProjectMapView
                key={JSON.stringify([serverId, machineId, folder])}
                serverId={serverId}
                machineId={machineId}
                folder={folder}
            />
        </>
    );
}
