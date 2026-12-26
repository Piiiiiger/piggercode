import * as React from 'react';
import { Platform, View, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { createStore } from 'zustand/vanilla';

import { KeyboardAwareScreen } from '@/components/ui/keyboardAvoidance/KeyboardAwareScreen';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';

import { ProjectMapCanvas, type ProjectMapCanvasHandle } from './map/ProjectMapCanvas';
import { ProjectMapPanel, closesProjectMapPanel } from './panel/ProjectMapPanel';
import {
    PROJECT_MAP_PANEL_GAP, PROJECT_MAP_PANEL_WIDTH, placeProjectMapPanel, type ProjectMapInView, type ProjectMapPanelPlace,
} from './panel/projectMapPanelPlace';
import { useProjectMap, useProjectMapController } from './projectMapContext';
import { ProjectMapFoot } from './ProjectMapFoot';
import { ProjectMapNotice } from './ProjectMapNotice';
import { ProjectMapToolbar } from './ProjectMapToolbar';

/** Up to this width the map is a list. */
const LIST_UP_TO = 480;
/** Where the map cannot be made smaller, the panel has a place of its own: below the map up to this width, else beside it. */
const DOCKED_BELOW_UP_TO = 760;
const DOCKED_WIDTH = 372;
/** From this much room on, such a map has branches on both sides of the project. */
const BOTH_SIDES_FROM = 860;

/** A press on anything of the page that takes no focus leaves it with the page, whose keys go on working. */
const WEB_PAGE_STYLE = Platform.OS === 'web' ? { outlineStyle: 'none' } as unknown as ViewStyle : null;

const stylesheet = StyleSheet.create((theme) => ({
    page: {
        flex: 1,
        minHeight: 0,
        backgroundColor: theme.colors.background.canvas,
    },
    // The panel comes before the map, for the keyboard to reach it from there with Shift and Tab.
    body: {
        position: 'relative',
        flex: 1,
        minHeight: 0,
        flexDirection: 'row-reverse',
    },
    bodyDockedBelow: {
        flexDirection: 'column-reverse',
    },
    stage: {
        position: 'relative',
        flex: 1,
        minWidth: 0,
        minHeight: 0,
    },
    docked: {
        width: DOCKED_WIDTH,
        borderLeftWidth: StyleSheet.hairlineWidth,
        borderLeftColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    dockedBelow: {
        width: undefined,
        height: '46%',
        borderLeftWidth: 0,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.strong,
    },
    floating: {
        position: 'absolute',
        zIndex: 1,
    },
    floatingLeft: { top: PROJECT_MAP_PANEL_GAP, left: PROJECT_MAP_PANEL_GAP, width: PROJECT_MAP_PANEL_WIDTH },
    floatingRight: { top: PROJECT_MAP_PANEL_GAP, right: PROJECT_MAP_PANEL_GAP, width: PROJECT_MAP_PANEL_WIDTH },
    floatingTop: { top: PROJECT_MAP_PANEL_GAP, left: PROJECT_MAP_PANEL_GAP, right: PROJECT_MAP_PANEL_GAP },
    floatingBottom: { bottom: PROJECT_MAP_PANEL_GAP, left: PROJECT_MAP_PANEL_GAP, right: PROJECT_MAP_PANEL_GAP },
}));

const FLOATING_AT = {
    left: 'floatingLeft', right: 'floatingRight', top: 'floatingTop', bottom: 'floatingBottom',
} as const satisfies Record<ProjectMapPanelPlace['side'], keyof typeof stylesheet>;

export type ProjectMapWorkspaceProps = Readonly<{
    /** Where the file is, as the user would say it. */
    place: string;
    onOpenText: () => void;
    onSeeEarlier: () => void;
    onOpenSession: (prompt: string) => void;
}>;

/** The map of a project that has one. It has the page to itself; the panel comes with what is chosen, and goes with it. */
export function ProjectMapWorkspace(props: ProjectMapWorkspaceProps) {
    const { onOpenText } = props;
    const styles = stylesheet;
    const controller = useProjectMapController();
    const canvas = React.useRef<ProjectMapCanvasHandle>(null);
    const [width, setWidth] = React.useState<number | null>(null);
    const [namesOnly, setNamesOnly] = React.useState(false);
    // It changes with every step of a wheel: only what shows it draws itself again.
    const [zoom] = React.useState(() => createStore<{ scale: number }>(() => ({ scale: 1 })));
    const onScale = React.useCallback((scale: number) => { zoom.setState({ scale }); }, [zoom]);

    // The panel shows the chosen item or, when asked for, the prompt of the whole map.
    const selectedId = useProjectMap((state) => state.selectedId);
    const [isWhole, setIsWhole] = React.useState(false);
    if (isWhole && selectedId !== null) setIsWhole(false);
    const isPanelOpen = isWhole || selectedId !== null;
    const [leftOut, setLeftOut] = React.useState<ReadonlySet<string>>(new Set());
    const toggleLeftOut = React.useCallback((id: string) => {
        setLeftOut((current) => {
            const next = new Set(current);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    }, []);
    const closePanel = React.useCallback(() => {
        canvas.current?.focus();
        controller.select(null);
        setIsWhole(false);
    }, [controller]);
    const toggleWhole = () => {
        if (isWhole) closePanel();
        else {
            controller.select(null);
            setIsWhole(true);
        }
    };

    const [panelAt, setPanelAt] = React.useState<ProjectMapPanelPlace>({ side: 'right', maxHeight: 0 });
    const onInView = React.useCallback((inView: ProjectMapInView) => {
        setPanelAt((current) => {
            const next = placeProjectMapPanel(inView, current);
            return next.side === current.side && next.maxHeight === current.maxHeight ? current : next;
        });
    }, []);

    const hasTwoSides = useProjectMap((state) => state.doc.root.children.length > 1);
    const stacked = width !== null && width <= LIST_UP_TO;
    const isFloating = Platform.OS === 'web' && !stacked;
    const isDockedBelow = !isFloating && width !== null && width <= DOCKED_BELOW_UP_TO;
    const hasRoomForBoth = isFloating || (width ?? 0) - DOCKED_WIDTH >= BOTH_SIDES_FROM;
    const layout = stacked ? 'stacked' : hasTwoSides && hasRoomForBoth ? 'both' : 'right';

    const handleKey = (event: React.KeyboardEvent<HTMLElement>) => {
        if (isPanelOpen && closesProjectMapPanel(event)) {
            event.preventDefault();
            closePanel();
        }
        if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
        if (['INPUT', 'TEXTAREA'].includes((event.target as HTMLElement).tagName)) return; // there it undoes typing
        event.preventDefault();
        if (event.shiftKey) controller.redo();
        else controller.undo();
    };
    const panel = isPanelOpen ? (
        <ProjectMapPanel
            stacked={stacked}
            leftOut={leftOut}
            onToggleLeftOut={toggleLeftOut}
            onClose={closePanel}
            onOpenSession={props.onOpenSession}
        />
    ) : null;
    return (
        <KeyboardAwareScreen
            testID="project-map-page"
            style={[styles.page, WEB_PAGE_STYLE]}
            onLayout={({ nativeEvent }) => {
                // Behind another tab it has no width: it stays as it is then.
                if (nativeEvent.layout.width > 0) setWidth(Math.round(nativeEvent.layout.width));
            }}
            {...(Platform.OS === 'web' ? { onKeyDown: handleKey, tabIndex: -1 } : null)}
        >
            <ProjectMapToolbar
                isWholePromptOpen={isWhole}
                onToggleWholePrompt={toggleWhole}
                {...(stacked ? null : { descriptions: { shown: !namesOnly, onChange: (shown) => setNamesOnly(!shown) } })}
                onOpenText={onOpenText}
            />
            <ProjectMapNotice onOpenText={onOpenText} onSeeEarlier={props.onSeeEarlier} />
            {width === null ? null : (
                <View style={[styles.body, isDockedBelow ? styles.bodyDockedBelow : null]}>
                    {panel === null ? null : isFloating ? (
                        <FloatingOverlay
                            surfaceChrome="theme"
                            scrollEnabled={false}
                            maxHeight={panelAt.maxHeight}
                            containerStyle={[styles.floating, styles[FLOATING_AT[panelAt.side]]]}
                        >
                            {panel}
                        </FloatingOverlay>
                    ) : (
                        <View style={[styles.docked, isDockedBelow ? styles.dockedBelow : null]}>{panel}</View>
                    )}
                    <View style={styles.stage}>
                        <ProjectMapCanvas
                            key={stacked ? 'list' : 'map'}
                            ref={canvas}
                            layout={layout}
                            width={width}
                            namesOnly={namesOnly}
                            onNamesOnlyChange={setNamesOnly}
                            covered={isFloating && isPanelOpen ? panelAt.side : null}
                            onScale={onScale}
                            onInView={onInView}
                            onPressEmpty={closePanel}
                        />
                    </View>
                </View>
            )}
            <ProjectMapFoot
                place={props.place}
                onOpenText={onOpenText}
                {...(isFloating ? { zoom: { store: zoom, by: (larger) => canvas.current?.zoom(larger), fit: () => canvas.current?.fit() } } : null)}
            />
        </KeyboardAwareScreen>
    );
}
