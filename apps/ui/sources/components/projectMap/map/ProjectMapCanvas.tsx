import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { findProjectMapItem, placeProjectMapBranches } from '@/sync/domains/projectMap/projectMapEdits';
import { t } from '@/text';

import { useProjectMap, useProjectMapController } from '../projectMapContext';
import { nearestCard, type CardBox, type CardDirection } from './nearestCard';
import { ProjectMapItems } from './ProjectMapBranch';
import { ProjectMapCanvasProvider, type ProjectMapLayout } from './projectMapCanvasContext';
import { ProjectMapCard } from './ProjectMapCard';
import { ProjectMapStage } from './ProjectMapStage';
import type { ProjectMapStageHandle } from './projectMapStageTypes';

const ARROWS: Readonly<Record<string, CardDirection>> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

const styles = StyleSheet.create({
    map: {
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingTop: 40,
        paddingBottom: 56,
        paddingHorizontal: 18,
        ...Platform.select({ web: { width: 'max-content', minWidth: '100%', minHeight: '100%' } as object, default: null }),
    },
    mapStacked: {
        paddingTop: 14,
        paddingBottom: 30,
        paddingHorizontal: 14,
        ...Platform.select({ web: { width: '100%' } as object, default: null }),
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

export type ProjectMapCanvasProps = Readonly<{
    layout: ProjectMapLayout;
    namesOnly: boolean;
    onNamesOnlyChange: (namesOnly: boolean) => void;
    /** Escape on the map: where typing goes next. */
    onLeave: () => void;
}>;

/** The map, drawn. A page that gets another layout draws it anew. */
export const ProjectMapCanvas = React.memo(function ProjectMapCanvas(props: ProjectMapCanvasProps) {
    const { layout, namesOnly, onNamesOnlyChange, onLeave } = props;
    const stacked = layout === 'stacked';
    const controller = useProjectMapController();
    const root = useProjectMap((state) => state.doc.root);
    const selectedId = useProjectMap((state) => state.selectedId);
    const namingId = useProjectMap((state) => state.namingId);
    const [cards] = React.useState(() => new Map<string, View>());
    const stage = React.useRef<ProjectMapStageHandle>(null);

    const [sides, setSides] = React.useState(() => placeProjectMapBranches(root));
    const placed = placeProjectMapBranches(root, sides);
    if (placed !== sides) setSides(placed);
    const isLeft = (id: string) => layout === 'both' && placed.get(id) === 'left';
    const left = root.children.filter((node) => isLeft(node.id));
    const right = root.children.filter((node) => !isLeft(node.id));

    // The first look is the whole project: with descriptions when they fit, otherwise the names, around the project.
    const [drawn, setDrawn] = React.useState(false);
    const [centred, setCentred] = React.useState(stacked);
    const onDrawn = React.useCallback((fits: boolean) => {
        onNamesOnlyChange(!stacked && !fits);
        setDrawn(true);
    }, [onNamesOnlyChange, stacked]);
    React.useLayoutEffect(() => {
        if (!drawn || stacked) return;
        const { selectedId: chosen, doc } = controller.store.getState();
        const card = cards.get(chosen ?? doc.root.id);
        if (card) stage.current?.centre(card);
        setCentred(true);
    }, [cards, controller, drawn, namesOnly, stacked]);

    // What is chosen comes into view; after a key it also gets the keyboard, so the next key goes on from there.
    const byKey = React.useRef(false);
    React.useLayoutEffect(() => {
        const card = cards.get(namingId ?? selectedId ?? '');
        if (card && centred) stage.current?.reveal(card);
        if (byKey.current && namingId === null) {
            byKey.current = false;
            (cards.get(selectedId ?? controller.store.getState().doc.root.id) as unknown as HTMLElement | undefined)?.focus({ preventScroll: true });
        }
    }, [cards, centred, controller, namingId, selectedId]);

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
        const id = state.selectedId ?? state.doc.root.id;
        const direction = ARROWS[key];
        if (direction) {
            act(() => {
                const boxes = [...cards].map(([other, card]) => [other, (card as unknown as HTMLElement).getBoundingClientRect() as CardBox] as const);
                const from = boxes.find(([other]) => other === id)?.[1];
                const next = from && nearestCard(from, boxes.filter(([other]) => other !== id), direction);
                controller.select(next ?? id);
            });
        } else if (key === ' ') act(() => controller.select(id));
        else if (key === 'Escape') {
            event.preventDefault();
            controller.select(id);
            onLeave();
        } else if (!state.editable) return;
        else if (key === 'Tab' && !event.shiftKey) act(() => controller.addInside(id));
        else if (key === 'Enter') act(() => controller.addBelow(id));
        else if (key === 'F2') act(() => controller.startNaming(id));
        else if (key === 'Delete' || key === 'Backspace') act(() => controller.remove(id));
    };

    const shared = React.useMemo(() => ({ stacked, namesOnly, cards }), [cards, namesOnly, stacked]);
    return (
        <ProjectMapCanvasProvider value={shared}>
            <ProjectMapStage ref={stage} stacked={stacked} onDrawn={onDrawn} onPressEmpty={() => controller.select(null)}>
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
});
