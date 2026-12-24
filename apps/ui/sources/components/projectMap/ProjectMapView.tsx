import * as React from 'react';
import { Platform, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { StyleSheet } from 'react-native-unistyles';

import { KeyboardAwareScreen } from '@/components/ui/keyboardAvoidance/KeyboardAwareScreen';
import { Text } from '@/components/ui/text/Text';
import { useIsHostVisible } from '@/hooks/ui/useIsHostVisible';
import { projectMapFilePath } from '@/sync/domains/projectMap/projectMapFile';
import { useSessionExplorerMachines } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import { readHostWindowFocus } from '@/utils/runtime/readHostWindowFocus';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

import type { ProjectMapTarget } from './file/projectMapFileAccess';
import { ProjectMapCanvas } from './map/ProjectMapCanvas';
import { ProjectMapPanel } from './panel/ProjectMapPanel';
import { ProjectMapProvider, useProjectMap, useProjectMapController } from './projectMapContext';
import { createProjectMapController } from './projectMapController';
import { ProjectMapNotice } from './ProjectMapNotice';
import { ProjectMapStart } from './ProjectMapStart';
import { ProjectMapTextPane } from './ProjectMapTextPane';
import { ProjectMapToolbar } from './ProjectMapToolbar';
import { useProjectMapNewSession } from './useProjectMapNewSession';

/** Up to this width everything goes below one another. */
const STACKED_UP_TO = 760;
const PANEL_WIDTH = 372;
/** From this much room on, the map has branches on both sides of the project. */
const BOTH_SIDES_FROM = 860;

const stylesheet = StyleSheet.create((theme) => ({
    page: {
        flex: 1,
        minHeight: 0,
        backgroundColor: theme.colors.background.canvas,
    },
    body: {
        flex: 1,
        minHeight: 0,
        flexDirection: 'row',
    },
    bodyStacked: {
        flexDirection: 'column',
    },
    stage: {
        position: 'relative',
        flex: 1,
        minWidth: 0,
        minHeight: 0,
    },
    panel: {
        width: PANEL_WIDTH,
        borderLeftWidth: StyleSheet.hairlineWidth,
        borderLeftColor: theme.colors.border.default,
    },
    panelStacked: {
        height: '46%',
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.strong,
    },
    keys: {
        position: 'absolute',
        left: 16,
        bottom: 12,
        paddingVertical: 3,
        paddingHorizontal: 10,
        borderRadius: 8,
        fontSize: 12,
        color: theme.colors.text.secondary,
        backgroundColor: theme.colors.background.canvas,
    },
}));

/** The map of one project. Another project is another map: give each a `key` of its own. */
export function ProjectMapView(props: ProjectMapTarget) {
    const { serverId, machineId, folder } = props;
    const [controller] = React.useState(() => createProjectMapController({ serverId, machineId, folder }));
    React.useEffect(() => {
        void controller.open();
        return () => { void controller.settleAndSave(); };
    }, [controller]);
    return (
        <ProjectMapProvider value={controller}>
            <ProjectMapPage />
        </ProjectMapProvider>
    );
}

function ProjectMapPage() {
    const styles = stylesheet;
    const controller = useProjectMapController();
    const { target } = controller;
    const isReady = useProjectMap((state) => state.phase === 'ready');
    const earlier = useProjectMap((state) => state.earlier);
    const newSession = useProjectMapNewSession(target);
    const machines = useSessionExplorerMachines();
    const machine = machines.find((candidate) => candidate.machineId === target.machineId);
    const path = formatPathRelativeToHome(projectMapFilePath(target.folder), machine?.homeDir ?? undefined);
    const place = machine ? `${machine.label} · ${path}` : path;

    const [pane, setPane] = React.useState<'map' | 'text' | 'earlier'>('map');
    const showMap = () => setPane('map');
    const openText = async () => {
        if (await controller.openText()) setPane('text');
    };

    // Agents and other devices change the file too: it is read again whenever the page is looked at again (also
    // when its text is closed), and what was being typed is saved when it is left.
    const isWindowVisible = useIsHostVisible();
    const isPageFocused = useIsFocused();
    const isLookedAt = isWindowVisible && isPageFocused;
    const isTextOpen = pane === 'text';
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
    }, [controller, isLookedAt, isTextOpen]);

    if (pane === 'earlier' && earlier !== null) {
        return <View style={styles.page}><ProjectMapTextPane text={earlier} onClose={showMap} /></View>;
    }
    if (!isReady) {
        return (
            <View style={styles.page}>
                <ProjectMapStart place={place} onGenerate={newSession.generate} onSeeEarlier={() => setPane('earlier')} />
            </View>
        );
    }
    if (isTextOpen) {
        return (
            <KeyboardAwareScreen style={styles.page}>
                <ProjectMapTextPane
                    text={controller.store.getState().text}
                    onApply={(text) => {
                        controller.applyText(text);
                        showMap();
                    }}
                    onClose={() => {
                        controller.closeText();
                        showMap();
                    }}
                />
            </KeyboardAwareScreen>
        );
    }
    return (
        <ProjectMapWorkspace
            place={place}
            onOpenText={() => { void openText(); }}
            onSeeEarlier={() => setPane('earlier')}
            onOpenSession={newSession.open}
        />
    );
}

function ProjectMapWorkspace(props: Readonly<{
    place: string;
    onOpenText: () => void;
    onSeeEarlier: () => void;
    onOpenSession: (prompt: string) => void;
}>) {
    const styles = stylesheet;
    const controller = useProjectMapController();
    const [width, setWidth] = React.useState<number | null>(null);
    const [namesOnly, setNamesOnly] = React.useState(false);
    const nameField = React.useRef<{ focus: () => void }>(null);
    const hasTwoSides = useProjectMap((state) => state.doc.root.children.length > 1);
    const editable = useProjectMap((state) => state.editable);

    const stacked = width !== null && width <= STACKED_UP_TO;
    const layout = stacked ? 'stacked' : hasTwoSides && (width ?? 0) - PANEL_WIDTH >= BOTH_SIDES_FROM ? 'both' : 'right';

    const handleKey = (event: React.KeyboardEvent<HTMLElement>) => {
        if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
        if (['INPUT', 'TEXTAREA'].includes((event.target as HTMLElement).tagName)) return; // there it undoes typing
        event.preventDefault();
        if (event.shiftKey) controller.redo();
        else controller.undo();
    };
    return (
        <KeyboardAwareScreen
            testID="project-map-page"
            style={styles.page}
            onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
            {...(Platform.OS === 'web' ? { onKeyDown: handleKey } : null)}
        >
            <ProjectMapToolbar
                place={props.place}
                stacked={stacked}
                namesOnly={namesOnly}
                onNamesOnlyChange={setNamesOnly}
                onOpenText={props.onOpenText}
            />
            <ProjectMapNotice onOpenText={props.onOpenText} onSeeEarlier={props.onSeeEarlier} />
            {width === null ? null : (
                <View style={[styles.body, stacked ? styles.bodyStacked : null]}>
                    <View style={styles.stage}>
                        <ProjectMapCanvas
                            key={layout}
                            layout={layout}
                            namesOnly={namesOnly}
                            onNamesOnlyChange={setNamesOnly}
                            onLeave={() => nameField.current?.focus()}
                        />
                        {Platform.OS === 'web' && !stacked && editable ? (
                            <Text pointerEvents="none" style={styles.keys}>{t('projectMap.keys')}</Text>
                        ) : null}
                    </View>
                    <View style={stacked ? styles.panelStacked : styles.panel}>
                        <ProjectMapPanel stacked={stacked} nameField={nameField} onOpenSession={props.onOpenSession} />
                    </View>
                </View>
            )}
        </KeyboardAwareScreen>
    );
}
