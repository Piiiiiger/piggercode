import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { projectMapTrail, type ProjectMapSide } from '@/sync/domains/projectMap/projectMapEdits';
import type { ProjectMapNode } from '@piggercode/protocol';

import { useProjectMap } from '../projectMapContext';
import { ProjectMapCard } from './ProjectMapCard';
import { useProjectMapCanvas } from './projectMapCanvasContext';

const WIRE = 1.5;
/** Half the room between a card and the ones inside it: a wire crosses each half. */
const REACH = 16;
const BEND = 9;

const stylesheet = StyleSheet.create((theme) => ({
    branch: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    branchLeft: {
        flexDirection: 'row-reverse',
    },
    items: {
        position: 'relative',
        flexShrink: 0,
    },
    itemsRight: {
        paddingLeft: REACH * 2,
        alignItems: 'flex-start',
    },
    itemsLeft: {
        paddingRight: REACH * 2,
        alignItems: 'flex-end',
    },
    item: {
        position: 'relative',
        paddingVertical: 3,
    },
    topItem: {
        paddingVertical: 9,
    },
    itemNamesOnly: {
        paddingVertical: 1,
    },
    topItemNamesOnly: {
        paddingVertical: 6,
    },
    itemDense: {
        paddingVertical: 0,
    },
    topItemDense: {
        paddingVertical: 5,
    },
    wire: {
        position: 'absolute',
        width: REACH,
        borderColor: theme.colors.border.strong,
    },
    // From the card to the middle of the ones inside it.
    stem: {
        top: '50%',
        borderTopWidth: WIRE,
    },
    stemRight: { left: 0 },
    stemLeft: { right: 0 },
    // From there to one of them: up, down, or straight on.
    reachRight: { left: -REACH },
    reachLeft: { right: -REACH },
    rail: { top: 0, bottom: 0 },
    railRight: { borderLeftWidth: WIRE },
    railLeft: { borderRightWidth: WIRE },
    railFirst: { top: '50%', borderTopWidth: WIRE },
    railLast: { bottom: '50%', borderBottomWidth: WIRE },
    railFirstRight: { borderTopLeftRadius: BEND },
    railFirstLeft: { borderTopRightRadius: BEND },
    railLastRight: { borderBottomLeftRadius: BEND },
    railLastLeft: { borderBottomRightRadius: BEND },
    // A narrow page: the ones inside go below, indented along one line.
    stackedItems: {
        marginLeft: 13,
        paddingLeft: 10,
        borderLeftWidth: WIRE,
        borderColor: theme.colors.border.strong,
    },
    stackedItem: {
        paddingVertical: 4,
    },
    raised: {
        zIndex: 1,
    },
}));

/** An item with everything inside it. Boxes in boxes place the cards; nothing computes where they go. */
export const ProjectMapBranch = React.memo(function ProjectMapBranch(props: Readonly<{
    node: ProjectMapNode;
    depth: number;
    side: ProjectMapSide;
}>) {
    const { node, depth, side } = props;
    const styles = stylesheet;
    const { stacked } = useProjectMapCanvas();
    const isFolded = useProjectMap((state) => state.foldedIds.has(node.id));
    return (
        <View style={stacked ? null : [styles.branch, side === 'left' ? styles.branchLeft : null]}>
            <ProjectMapCard node={node} depth={depth} side={side} />
            {isFolded ? null : <ProjectMapItems nodes={node.children} depth={depth + 1} side={side} />}
        </View>
    );
});

/** The items inside another one, with the wires to them. */
export function ProjectMapItems(props: Readonly<{ nodes: ReadonlyArray<ProjectMapNode>; depth: number; side: ProjectMapSide }>) {
    const { nodes, depth, side } = props;
    const styles = stylesheet;
    const { stacked, namesOnly, dense } = useProjectMapCanvas();
    // The ＋ of the chosen card reaches over the parts around it, and those drawn later would cover it.
    const raisedId = useProjectMap(({ selectedId }) => (
        (selectedId !== null && nodes.find((node) => projectMapTrail(node, selectedId).length > 0)?.id) || null
    ));
    if (nodes.length === 0) return null;
    if (stacked) {
        return (
            <View role="group" style={styles.stackedItems}>
                {nodes.map((node) => (
                    <View key={node.id} style={styles.stackedItem}>
                        <ProjectMapBranch node={node} depth={depth} side={side} />
                    </View>
                ))}
            </View>
        );
    }
    const isLeft = side === 'left';
    const isTop = depth === 1;
    return (
        <View role="group" style={[styles.items, isLeft ? styles.itemsLeft : styles.itemsRight]}>
            <View pointerEvents="none" style={[styles.wire, styles.stem, isLeft ? styles.stemLeft : styles.stemRight]} />
            {nodes.map((node, index) => {
                const isFirst = index === 0;
                const isLast = index === nodes.length - 1;
                const reach = [styles.wire, isLeft ? styles.reachLeft : styles.reachRight];
                return (
                    <View
                        key={node.id}
                        style={[
                            styles.item,
                            isTop ? styles.topItem : null,
                            namesOnly ? (isTop ? styles.topItemNamesOnly : styles.itemNamesOnly) : null,
                            dense ? (isTop ? styles.topItemDense : styles.itemDense) : null,
                            node.id === raisedId ? styles.raised : null,
                        ]}
                    >
                        {isFirst && isLast ? null : (
                            <View
                                pointerEvents="none"
                                style={[
                                    reach,
                                    styles.rail,
                                    isLeft ? styles.railLeft : styles.railRight,
                                    isFirst ? [styles.railFirst, isLeft ? styles.railFirstLeft : styles.railFirstRight] : null,
                                    isLast ? [styles.railLast, isLeft ? styles.railLastLeft : styles.railLastRight] : null,
                                ]}
                            />
                        )}
                        {isFirst === isLast ? <View pointerEvents="none" style={[reach, styles.stem]} /> : null}
                        <ProjectMapBranch node={node} depth={depth} side={side} />
                    </View>
                );
            })}
        </View>
    );
}
