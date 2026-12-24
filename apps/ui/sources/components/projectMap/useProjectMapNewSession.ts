import * as React from 'react';
import { useRouter } from 'expo-router';

import { useNewSessionActiveServerSource } from '@/components/sessions/new/hooks/serverTarget/useNewSessionActiveServerSource';
import { useNewSessionServerTargetState } from '@/components/sessions/new/hooks/serverTarget/useNewSessionServerTargetState';
import { openNewSessionInDirectory } from '@/components/sessions/new/navigation/openNewSessionInDirectory';
import { Modal } from '@/modal';
import { resolveServerProfileScopeId } from '@/sync/domains/server/serverProfiles';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { useSettings } from '@/sync/domains/state/storage';
import { t } from '@/text';

import type { ProjectMapTarget } from './file/projectMapFileAccess';

/**
 * Opens the new-session page in the project a map belongs to, with the prompt written: on its own computer and
 * server, or not at all. False when that server does not allow it now.
 */
export function useProjectMapNewSession(target: ProjectMapTarget): (prompt: string) => boolean {
    const router = useRouter();
    const settings = useSettings() ?? settingsDefaults;
    const { activeServerId, serverProfiles } = useNewSessionActiveServerSource();
    const { rejectedRequestedServerId } = useNewSessionServerTargetState({
        settings,
        activeServerId,
        serverProfiles,
        request: { spawnServerIdParam: target.serverId },
    });

    return React.useCallback((prompt) => {
        // The new-session page would quietly go to another server, where this computer and folder do not exist.
        if (rejectedRequestedServerId) {
            const profile = serverProfiles.find((candidate) => (
                resolveServerProfileScopeId(candidate) === rejectedRequestedServerId || candidate.id === rejectedRequestedServerId
            ));
            Modal.alert(
                t('projectMap.start.otherServerTitle', { server: profile?.name ?? rejectedRequestedServerId }),
                t('projectMap.start.otherServerBody'),
            );
            return false;
        }
        openNewSessionInDirectory(router, {
            serverId: target.serverId, machineId: target.machineId, directory: target.folder, prompt,
        });
        return true;
    }, [rejectedRequestedServerId, router, serverProfiles, target]);
}
