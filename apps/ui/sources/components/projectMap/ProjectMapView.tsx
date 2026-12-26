import * as React from 'react';
import { View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { StyleSheet } from 'react-native-unistyles';

import { KeyboardAwareScreen } from '@/components/ui/keyboardAvoidance/KeyboardAwareScreen';
import { useIsHostVisible } from '@/hooks/ui/useIsHostVisible';
import { projectMapFilePath } from '@piggercode/protocol';
import { useSessionExplorerMachines, useSetting } from '@/sync/domains/state/storage';
import { subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import { readHostWindowFocus } from '@/utils/runtime/readHostWindowFocus';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

import type { ProjectMapTarget } from './file/projectMapFileAccess';
import { ProjectMapProvider, useProjectMap, useProjectMapController } from './projectMapContext';
import { createProjectMapController } from './projectMapController';
import { ProjectMapStart } from './ProjectMapStart';
import { ProjectMapTextPane } from './ProjectMapTextPane';
import { ProjectMapWorkspace } from './ProjectMapWorkspace';
import { useProjectMapNewSession } from './useProjectMapNewSession';

const stylesheet = StyleSheet.create((theme) => ({
    page: {
        flex: 1,
        minHeight: 0,
        backgroundColor: theme.colors.background.canvas,
    },
}));

type ProjectMapSurroundings = Readonly<{
    /** False while another tab is in front of it. */
    isActive?: boolean;
    /** Whether an agent that may change the map is at work: the file is read again as soon as that has finished. */
    isAgentWorking?: boolean;
    /** The agent of the session beside it: asked first when there is a map to be made. */
    sessionAgentId?: string | null;
}>;

/** The map of one project. Another project is another map: give each a `key` of its own. */
export function ProjectMapView(props: ProjectMapTarget & ProjectMapSurroundings) {
    const { serverId, machineId, folder, isActive = true, isAgentWorking = false, sessionAgentId = null } = props;
    const [controller] = React.useState(() => createProjectMapController({ serverId, machineId, folder }));
    React.useEffect(() => {
        void controller.open();
        return () => { void controller.close(); };
    }, [controller]);
    return (
        <ProjectMapProvider value={controller}>
            <ProjectMapPage isActive={isActive} isAgentWorking={isAgentWorking} sessionAgentId={sessionAgentId} />
        </ProjectMapProvider>
    );
}

/**
 * Has the map compared with its project when the page is opened or come back to, and when the agent beside it has
 * finished: not over and over, and not while the page is out of sight.
 */
function useProjectMapUpdates(isInFront: boolean, isWindowVisible: boolean, isAgentWorking: boolean): void {
    const controller = useProjectMapController();
    const isOn = useSetting('projectMapAutoUpdate');
    const isOpen = useProjectMap((state) => state.phase === 'ready' && state.editable && state.draft === null);
    const mayUpdate = isOn && isOpen && isInFront && !isAgentWorking;
    const isDue = React.useRef(true);
    React.useEffect(() => {
        if (!mayUpdate) isDue.current = true;
        else if (isWindowVisible && isDue.current) {
            isDue.current = false;
            void controller.update();
        }
    }, [controller, isWindowVisible, mayUpdate]);
}

function ProjectMapPage({ isActive, isAgentWorking, sessionAgentId }: Required<ProjectMapSurroundings>) {
    const styles = stylesheet;
    const controller = useProjectMapController();
    const { target } = controller;
    const isReady = useProjectMap((state) => state.phase === 'ready');
    const isTextOpen = useProjectMap((state) => state.draft !== null);
    const openSession = useProjectMapNewSession(target);
    const machines = useSessionExplorerMachines();
    const machine = machines.find((candidate) => candidate.machineId === target.machineId);
    const path = formatPathRelativeToHome(projectMapFilePath(target.folder), machine?.homeDir ?? undefined);
    const place = machine ? `${machine.label} · ${path}` : path;

    // The earlier version that is being read. It stays the same one, whatever comes in meanwhile.
    const [reading, setReading] = React.useState<string | null>(null);
    const seeEarlier = () => setReading(controller.store.getState().earlier);

    // Agents and other devices change the file too: it is read again whenever the page is looked at again, or the
    // agent beside it begins or ends a turn. What was being typed is saved when the page is left.
    const isWindowVisible = useIsHostVisible();
    const isPageFocused = useIsFocused();
    const isLookedAt = isWindowVisible && isPageFocused && isActive;
    React.useEffect(() => {
        if (!isLookedAt) {
            void controller.settleAndSave();
            return undefined;
        }
        void controller.reread();
        // The window can stay in sight while another one is used: coming back to it counts as well.
        return subscribeToRuntimeActiveChange(() => {
            if (readHostWindowFocus() !== false) void controller.reread();
        }, { includeWindowFocus: true });
    }, [controller, isAgentWorking, isLookedAt]);
    useProjectMapUpdates(isPageFocused && isActive, isWindowVisible, isAgentWorking);

    if (reading !== null) {
        return <View style={styles.page}><ProjectMapTextPane text={reading} onClose={() => setReading(null)} /></View>;
    }
    if (!isReady) {
        return (
            <View style={styles.page}>
                <ProjectMapStart
                    place={place}
                    machine={machine}
                    sessionAgentId={sessionAgentId}
                    isLookedAt={isLookedAt}
                    onSeeEarlier={seeEarlier}
                />
            </View>
        );
    }
    if (isTextOpen) return <ProjectMapTextEditor />;
    return (
        <ProjectMapWorkspace
            place={place}
            onOpenText={() => { void controller.openText(); }}
            onSeeEarlier={seeEarlier}
            onOpenSession={openSession}
        />
    );
}

function ProjectMapTextEditor() {
    const styles = stylesheet;
    const { typeText, applyText, closeText } = useProjectMapController();
    const draft = useProjectMap((state) => state.draft);
    return (
        <KeyboardAwareScreen style={styles.page}>
            <ProjectMapTextPane text={draft ?? ''} edit={{ onType: typeText, onApply: applyText }} onClose={closeText} />
        </KeyboardAwareScreen>
    );
}
