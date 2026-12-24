import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveAgentIdFromSessionMetadata } from '@piggercode/agents';

import { useSessionFolder } from '@/components/sessions/model/useSessionMachineTarget';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { getStorage, useSessionServerId } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { deriveSessionRuntimePresentationStateForSession } from '@/utils/sessions/sessionUtils';

import { ProjectMapView } from './ProjectMapView';

const stylesheet = StyleSheet.create((theme) => ({
    page: {
        flex: 1,
        minHeight: 0,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        backgroundColor: theme.colors.background.canvas,
    },
    icon: {
        color: theme.colors.text.secondary,
    },
}));

export type SessionProjectMapViewProps = Readonly<{
    sessionId: string;
    isActive: boolean;
}>;

/** The project map of the folder a session works in, beside that session. */
export function SessionProjectMapView(props: SessionProjectMapViewProps) {
    const { sessionId, isActive } = props;
    const styles = stylesheet;
    const serverId = useSessionServerId(sessionId);
    const folder = useSessionFolder(sessionId);
    const isSessionKnown = getStorage()((state) => state.sessions[sessionId] !== undefined);
    const isAgentWorking = getStorage()((state) => {
        const session = state.sessions[sessionId];
        return session !== undefined && deriveSessionRuntimePresentationStateForSession(session, Date.now()).working;
    });
    const sessionAgentId = getStorage()((state) => resolveAgentIdFromSessionMetadata(state.sessions[sessionId]?.metadata));
    if (folder) {
        return (
            <ProjectMapView
                key={JSON.stringify([serverId, folder.machineId, folder.basePath])}
                serverId={serverId}
                machineId={folder.machineId}
                folder={folder.basePath}
                isActive={isActive}
                isAgentWorking={isAgentWorking}
                sessionAgentId={sessionAgentId}
            />
        );
    }
    if (!isSessionKnown) return <View testID="session-project-map-loading" style={styles.page}><ActivitySpinner /></View>;
    return (
        <View style={styles.page}>
            <EmptyState
                testID="session-project-map-no-folder"
                icon={<Icon name="graph" size={ICON_SIZE.xl} color={styles.icon.color} />}
                title={t('projectMap.start.noFolderTitle')}
                subtitle={t('projectMap.start.noFolderBody')}
            />
        </View>
    );
}
