import * as React from 'react';
import { useRouter } from 'expo-router';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import {
    countSessionListSessionsByAgent,
    listSessionListAgentOptions,
    resolveSessionListAgentSelection,
} from '@/sync/domains/session/listing/sessionListAgentFilter';
import {
    useLocalSettingMutable,
    useSessionExplorerMachines,
    type SessionListViewItem,
} from '@/sync/domains/state/storage';

import type { SessionListAgentPickerProps } from './SessionListAgentPicker';
import { useInstalledAgentClis } from './useInstalledAgentClis';

const NO_ITEMS: ReadonlyArray<SessionListViewItem> = Object.freeze([]);

/**
 * What the session list's agent picker offers, wherever it stands: the agents the list's sessions run or an online
 * machine has, and the browser for provider sessions that are not in the list yet (null while that is off).
 * `picker` is null while there is no agent to offer.
 */
export function useSessionListAgentPicker(data: ReadonlyArray<SessionListViewItem> | null | undefined): Readonly<{
    picker: Omit<SessionListAgentPickerProps, 'look'> | null;
    onBrowse: (() => void) | null;
}> {
    const router = useRouter();
    const browseEnabled = useFeatureEnabled('sessions.direct');
    const items = data ?? NO_ITEMS;
    const [picked, onSelect] = useLocalSettingMutable('sessionListAgentFilterV1');
    const explorerMachines = useSessionExplorerMachines();
    // Only machines that run agents are probed for them or browsed for their provider history.
    const machines = React.useMemo(() => explorerMachines.filter((machine) => machine.agentsHosted), [explorerMachines]);
    // The machines are the active server's, which is also where a null server id points the capability cache.
    const { installed, detect: onOpen } = useInstalledAgentClis({ serverId: null, machines });
    const counts = React.useMemo(() => countSessionListSessionsByAgent(items), [items]);
    const selected = React.useMemo(() => resolveSessionListAgentSelection(picked, items), [items, picked]);
    const options = React.useMemo(
        () => listSessionListAgentOptions({ counts, installed, selected }),
        [counts, installed, selected],
    );
    const openBrowse = React.useCallback(() => {
        router.push('/direct/browse');
    }, [router]);
    const onBrowse = browseEnabled ? openBrowse : null;
    const offered = options.length > 0 || machines.some((machine) => machine.online);
    return { picker: offered ? { options, selected, counts, onSelect, onOpen, onBrowse } : null, onBrowse };
}
