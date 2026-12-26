import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { findProjectMapItem, placeProjectMapBranches, projectMapTrail } from '@/sync/domains/projectMap/projectMapEdits';
import { t } from '@/text';

import type { ProjectMapInView, ProjectMapPanelPlace } from '../panel/projectMapPanelPlace';
import { useProjectMap, useProjectMapController } from '../projectMapContext';
import { nearestCard, type CardBox, type CardDirection } from './nearestCard';
import { ProjectMapItems } from './ProjectMapBranch';
import { ProjectMapCanvasProvider, type ProjectMapLayout, type ProjectMapPress } from './projectMapCanvasContext';
import { ProjectMapCard } from './ProjectMapCard';
import { ProjectMapStage } from './ProjectMapStage';
import type { ProjectMapStageHandle } from './projectMapStageTypes';

const ARROWS: Readonly<Record<string, CardDirection>> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

const styles = StyleSheet.create({
    map: {
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        // Enough for the ＋ of a card at the edge.
        paddingVertical: 14,
        paddingHorizontal: 24,
    },
    mapStacked: {
        paddingTop: 14,
        paddingBottom: 30,
        paddingHorizontal: 14,
    },
    sides: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    // Until it is known where to start looking.
    unplaced: {
        opacity: 0,
    },
});

export type ProjectMapCanvasHandle = Readonly<{
    /** One step larger or smaller, around what is chosen. */
    zoom: (larger: boolean) => void;
    /** All of the map in view. */
    fit: () => void;
    /** Gives the keyboard to the chosen card, or else to the project. */
    focus: () => void;
}>;

export type ProjectMapCanvasProps = Readonly<{
    /** `both` as far as the page is concerned: a map that could not be read that way has its branches on one side. */
    layout: ProjectMapLayout;
    /** How wide the page is. */
    width: number;
    namesOnly: boolean;
    onNamesOnlyChange: (namesOnly: boolean) => void;
    /** From where the panel lies over the map. */
    covered: ProjectMapPanelPlace['side'] | null;
    onScale: (scale: number) => void;
    /** Another part of the map is looked at, or it is somewhere else on the page now. */
    onInView: (inView: ProjectMapInView) => void;
    onPressEmpty: () => void;
}>;

/** The map, drawn. */
export const ProjectMapCanvas = React.memo(React.forwardRef<ProjectMapCanvasHandle, ProjectMapCanvasProps>(function ProjectMapCanvas(props, ref) {
    const { width, namesOnly, onNamesOnlyChange, onScale, onInView, onPressEmpty } = props;
    const stacked = props.layout === 'stacked';
    const controller = useProjectMapController();
    const root = useProjectMap((state) => state.doc.root);
    const selectedId = useProjectMap((state) => state.selectedId);
    const namingId = useProjectMap((state) => state.namingId);
    const [cards] = React.useState(() => new Map<string, View>());
    const lastPress = React.useRef<ProjectMapPress | null>(null);
    const stage = React.useRef<ProjectMapStageHandle>(null);

    // Whether a map can be read with branches on both sides is known once it is drawn that way. It is found out again for
    // another width and with other cards, not while the map is worked on: then nothing should jump.
    const [tooWide, setTooWide] = React.useState<Readonly<{ namesOnly: boolean; needsWidth: number }> | null>(null);
    const isTooWide = tooWide !== null && tooWide.namesOnly === namesOnly && tooWide.needsWidth > width;
    const layout = props.layout === 'both' && isTooWide ? 'right' : props.layout;

    const [sides, setSides] = React.useState(() => placeProjectMapBranches(root));
    const placed = placeProjectMapBranches(root, sides);
    if (placed !== sides) setSides(placed);
    const isLeft = (id: string) => layout === 'both' && placed.get(id) === 'left';
    const left = root.children.filter((node) => isLeft(node.id));
    const right = root.children.filter((node) => !isLeft(node.id));

    // The first look is the whole project: with descriptions when they fit, otherwise the names, around the project.
    const [drawn, setDrawn] = React.useState(false);
    const [centred, setCentred] = React.useState(stacked);
    const onDrawn = React.useCallback((needsWidth: number, fits: boolean) => {
        if (layout === 'both' && needsWidth > width) setTooWide({ namesOnly, needsWidth });
        else if (!drawn) {
            onNamesOnlyChange(!stacked && !fits);
            setDrawn(true);
        }
    }, [drawn, layout, namesOnly, onNamesOnlyChange, stacked, width]);
    React.useLayoutEffect(() => {
        if (!drawn || stacked) return;
        const { selectedId: chosen, doc } = controller.store.getState();
        const card = cards.get(chosen ?? doc.root.id);
        if (card) stage.current?.centre(card);
        setCentred(true);
    }, [cards, controller, drawn, layout, namesOnly, stacked]);

    const chosenId = namingId ?? selectedId;
    const branchId = chosenId === null ? undefined : projectMapTrail(root, chosenId)[1]?.id;
    const chosenSide = branchId === undefined ? null : isLeft(branchId) ? 'left' : 'right';
    /** What is chosen comes into view, and the page learns where that is. */
    const showChosen = React.useCallback(() => {
        const card = cards.get(chosenId ?? '');
        const at = (card && stage.current?.reveal(card)) ?? null;
        const room = stage.current?.room();
        if (room) onInView({ room, card: at, side: chosenSide });
    }, [cards, chosenId, chosenSide, onInView]);
    React.useLayoutEffect(() => {
        if (centred) showChosen();
    }, [centred, showChosen]);

    const focusChosen = React.useCallback(() => {
        const card = cards.get(selectedId ?? controller.store.getState().doc.root.id) as unknown as HTMLElement | undefined;
        if (Platform.OS === 'web') card?.focus({ preventScroll: true });
    }, [cards, controller, selectedId]);
    // After a key what is chosen also gets the keyboard, so the next key goes on from there.
    const byKey = React.useRef(false);
    React.useLayoutEffect(() => {
        if (!byKey.current || namingId !== null) return;
        byKey.current = false;
        focusChosen();
    }, [focusChosen, namingId]);

    React.useImperativeHandle(ref, () => ({
        zoom: (larger) => {
            stage.current?.zoom(larger, cards.get(chosenId ?? '') ?? null);
            showChosen();
        },
        fit: () => {
            stage.current?.fit();
            showChosen();
        },
        focus: focusChosen,
    }), [cards, chosenId, focusChosen, showChosen]);

    const handleKey = (event: React.KeyboardEvent<HTMLElement>) => {
        // While an input method is choosing characters, Enter and Tab belong to it (Safari says 229 instead).
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        const act = (action: () => void) => {
            event.preventDefault();
            event.stopPropagation();
            byKey.current = true;
            action();
        };
        const state = controller.store.getState();
        const { key } = event;
        if (state.namingId !== null) {
            const id = state.namingId;
            if (key === 'Enter') act(() => controller.finishNaming(true));
            else if (key === 'Escape') act(() => controller.finishNaming(false));
            else if (key === 'Tab' && !event.shiftKey) {
                act(() => {
                    controller.finishNaming(true);
                    if (findProjectMapItem(controller.store.getState().doc.root, id)) controller.addInside(id);
                });
            }
            return;
        }
        if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).getAttribute('role') !== 'treeitem') return;
        const focusedId = [...cards].find(([, card]) => (card as unknown) === event.target)?.[0];
        const id = state.selectedId ?? focusedId ?? state.doc.root.id;
        const direction = ARROWS[key];
        if (direction) {
            act(() => {
                const boxes = [...cards].map(([other, card]) => [other, (card as unknown as HTMLElement).getBoundingClientRect() as CardBox] as const);
                const from = boxes.find(([other]) => other === id)?.[1];
                const next = from && nearestCard(from, boxes.filter(([other]) => other !== id), direction);
                controller.select(next ?? id);
            });
        } else if (key === ' ') act(() => controller.select(id));
        else if (!state.editable) return;
        else if (key === 'Tab' && !event.shiftKey) act(() => controller.addInside(id));
        else if (key === 'Enter') act(() => controller.addBelow(id));
        else if (key === 'F2') act(() => controller.startNaming(id));
        else if (key === 'Delete' || key === 'Backspace') act(() => controller.remove(id));
    };

    const shared = React.useMemo(() => (
        { stacked, namesOnly, dense: namesOnly && !stacked && Platform.OS === 'web', cards, lastPress }
    ), [cards, namesOnly, stacked]);
    return (
        <ProjectMapCanvasProvider value={shared}>
            <ProjectMapStage
                ref={stage}
                stacked={stacked}
                held={namingId !== null}
                covered={props.covered}
                onDrawn={onDrawn}
                onScale={onScale}
                onFitted={showChosen}
                onPressEmpty={onPressEmpty}
            >
                <View
                    testID="project-map"
                    role="tree"
                    accessibilityLabel={t('projectMap.title')}
                    style={[styles.map, stacked ? styles.mapStacked : null, centred ? null : styles.unplaced]}
                    {...(Platform.OS === 'web' ? { onKeyDownCapture: handleKey } : null)}
                >
                    {stacked ? (
                        <View style={{ alignSelf: 'stretch' }}>
                            <ProjectMapCard node={root} depth={0} side="right" />
                            <ProjectMapItems nodes={root.children} depth={1} side="right" />
                        </View>
                    ) : (
                        <View style={styles.sides}>
                            <ProjectMapItems nodes={left} depth={1} side="left" />
                            <ProjectMapCard node={root} depth={0} side="right" />
                            <ProjectMapItems nodes={right} depth={1} side="right" />
                        </View>
                    )}
                </View>
            </ProjectMapStage>
        </ProjectMapCanvasProvider>
    );
}));
