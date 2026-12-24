import * as React from 'react';
import { useRouter } from 'expo-router';

import { useNewSessionActiveServerSource } from '@/components/sessions/new/hooks/serverTarget/useNewSessionActiveServerSource';
import { useNewSessionServerTargetState } from '@/components/sessions/new/hooks/serverTarget/useNewSessionServerTargetState';
import { openNewSessionInDirectory } from '@/components/sessions/new/navigation/openNewSessionInDirectory';
import { Modal } from '@/modal';
import { projectMapFilePath } from '@/sync/domains/projectMap/projectMapFile';
import { resolveServerProfileScopeId } from '@/sync/domains/server/serverProfiles';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { useSettings } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { keepProjectMapOutOfGit, type ProjectMapTarget } from './file/projectMapFileAccess';

type NotPrepared = Exclude<Awaited<ReturnType<typeof keepProjectMapOutOfGit>>, Readonly<{ kind: 'done' }>>;

function whyNotPrepared(result: NotPrepared): string {
    switch (result.kind) {
        case 'failed': return result.message;
        case 'folderGone': return t('projectMap.start.folderGone');
        case 'changed': return t('projectMap.start.ignoreFileChanged');
        case 'notWhole': return t('projectMap.start.ignoreFileNotWhole', { before: result.before });
    }
}

export type ProjectMapNewSession = Readonly<{
    /** Opens the new-session page in the project with this prompt written. False when its server does not allow it now. */
    open: (prompt: string) => boolean;
    /**
     * Keeps the map-to-be out of Git, then opens the new-session page with the request to write it.
     * True once the ignore rules are in place, whether or not the user went on.
     */
    generate: () => Promise<boolean>;
}>;

/** Starts sessions for the project a map belongs to: on its own computer and server, or not at all. */
export function useProjectMapNewSession(target: ProjectMapTarget): ProjectMapNewSession {
    const router = useRouter();
    const settings = useSettings() ?? settingsDefaults;
    const { activeServerId, serverProfiles } = useNewSessionActiveServerSource();
    const { rejectedRequestedServerId } = useNewSessionServerTargetState({
        settings,
        activeServerId,
        serverProfiles,
        request: { spawnServerIdParam: target.serverId },
    });

    return React.useMemo(() => {
        // The new-session page would quietly go to another server, where this computer and folder do not exist.
        const isServerAllowed = () => {
            if (!rejectedRequestedServerId) return true;
            const profile = serverProfiles.find((candidate) => (
                resolveServerProfileScopeId(candidate) === rejectedRequestedServerId || candidate.id === rejectedRequestedServerId
            ));
            Modal.alert(
                t('projectMap.start.otherServerTitle', { server: profile?.name ?? rejectedRequestedServerId }),
                t('projectMap.start.otherServerBody'),
            );
            return false;
        };
        const open = (prompt: string) => {
            if (!isServerAllowed()) return false;
            openNewSessionInDirectory(router, {
                serverId: target.serverId, machineId: target.machineId, directory: target.folder, prompt,
            });
            return true;
        };
        const generate = async () => {
            if (!isServerAllowed()) return false;
            const ready = await keepProjectMapOutOfGit(target);
            if (ready.kind !== 'done') {
                Modal.alert(t('projectMap.start.notPreparedTitle'), whyNotPrepared(ready));
                return false;
            }
            const goOn = !ready.ownRules || await Modal.confirm(
                t('projectMap.start.ownRulesTitle'),
                t('projectMap.start.ownRulesBody'),
                { confirmText: t('projectMap.start.ownRulesContinue'), cancelText: t('common.cancel') },
            );
            if (goOn) open(t('projectMap.prompt.generate', { file: projectMapFilePath(target.folder) }));
            return true;
        };
        return { open, generate };
    }, [rejectedRequestedServerId, router, serverProfiles, target]);
}
