import { useShallow } from 'zustand/react/shallow';

import { getStorage } from '@/sync/domains/state/storage';
import {
    resolveMachineControlTargetForSessionFromState,
    resolveMachineTargetForSessionFromState,
    resolveSessionFolderFromState,
    type SessionMachineControlTarget,
    type SessionMachineTarget,
    type SessionMachineTargetState,
} from '@/sync/ops/sessionMachineTarget';

export function useSessionMachineTarget(sessionId: string): { machineId: string; basePath: string } | null {
    return getStorage()(
        useShallow((state) =>
            resolveMachineTargetForSessionFromState(state as SessionMachineTargetState, sessionId)
        )
    );
}

/** The computer and folder the session works in, also while that computer cannot be reached. */
export function useSessionFolder(sessionId: string): SessionMachineTarget | null {
    return getStorage()(useShallow((state) => resolveSessionFolderFromState(state as SessionMachineTargetState, sessionId)));
}

export function useSessionMachineControlTarget(sessionId: string): SessionMachineControlTarget | null {
    return getStorage()(
        useShallow((state) =>
            resolveMachineControlTargetForSessionFromState(state as SessionMachineTargetState, sessionId)
        )
    );
}
