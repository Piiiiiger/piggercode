import * as React from 'react';
import { Platform, Pressable, View, type GestureResponderEvent, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { FocusRing } from '@/components/ui/interaction/FocusRing';
import { useIsKeyboardModality } from '@/components/ui/interaction/inputModalityStore';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { projectMapItemsInside, type ProjectMapSide } from '@/sync/domains/projectMap/projectMapEdits';
import type { ProjectMapNode } from '@piggercode/protocol';
import { t } from '@/text';
import { readHostWindowFocus } from '@/utils/runtime/readHostWindowFocus';

import { projectMapItemTitle, useProjectMap, useProjectMapController, useProjectMapFolderName } from '../projectMapContext';
import { useProjectMapCanvas } from './projectMapCanvasContext';

/** Pressing a card again this soon renames it, the way a double click does. */
export const RENAME_PRESS_MS = 400;
/** A finger does not come down on exactly the same spot twice. */
const SAME_SPOT_PX = 20;

const WEB_CARD_STYLE = Platform.OS === 'web'
    ? { outlineStyle: 'none', scrollMargin: 28, cursor: 'pointer' } as unknown as ViewStyle
    : null;

const ADD_BUTTON_SIZE = 22;
/** How far its middle is from the card: on the wire that comes from there, or goes there. */
const ADD_BUTTON_REACH = 16;

const stylesheet = StyleSheet.create((theme) => ({
    place: {
        position: 'relative',
    },
    placeInRow: {
        flexShrink: 0,
    },
    // Its ＋ lies over the wires to the items inside.
    placeSelected: {
        zIndex: 1,
    },
    card: {
        maxWidth: 212,
        paddingTop: 4,
        paddingBottom: 5,
        paddingHorizontal: 9,
        borderWidth: 1.5,
        borderColor: 'transparent',
        borderRadius: 9,
    },
    topCard: {
        maxWidth: 184,
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderColor: theme.colors.border.strong,
        borderRadius: 11,
        backgroundColor: theme.colors.surface.base,
    },
    projectCard: {
        maxWidth: 210,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 13,
        backgroundColor: theme.colors.text.primary,
    },
    denseCard: {
        paddingTop: 1,
        paddingBottom: 2,
    },
    denseTopCard: {
        paddingVertical: 5,
    },
    // On a narrow page the cards are rows: as wide as there is room for, and tall enough for a finger.
    stackedCard: {
        maxWidth: undefined,
        minHeight: 44,
        justifyContent: 'center',
    },
    todoCard: {
        borderStyle: 'dashed',
        borderColor: theme.colors.state.warning.foreground,
        backgroundColor: theme.colors.state.warning.background,
    },
    doneCard: {
        backgroundColor: theme.colors.state.success.background,
    },
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    todoMark: {
        width: 12,
        height: 12,
        borderWidth: 1.5,
        borderRadius: 4,
        borderColor: theme.colors.state.warning.foreground,
    },
    doneMark: {
        color: theme.colors.state.success.foreground,
    },
    name: {
        flexShrink: 1,
        minWidth: 0,
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    topName: {
        fontSize: 14,
        lineHeight: 20,
    },
    projectName: {
        fontSize: 17,
        lineHeight: 24,
        color: theme.colors.background.canvas,
    },
    about: {
        fontSize: 12,
        lineHeight: 17,
        color: theme.colors.text.secondary,
    },
    updatedMark: {
        color: theme.colors.text.link,
    },
    projectAbout: {
        color: theme.colors.background.canvas,
        opacity: 0.8,
    },
    nameInput: {
        width: 170,
        maxWidth: '100%',
        paddingVertical: 1,
        paddingHorizontal: 6,
        borderWidth: 1.5,
        borderColor: theme.colors.focus.ring,
        borderRadius: 6,
        fontSize: 13,
        color: theme.colors.text.primary,
        backgroundColor: theme.colors.surface.base,
    },
    nameInputStacked: {
        flex: 1,
        width: undefined,
        minWidth: 0,
        minHeight: 32,
        fontSize: 16,
    },
    count: {
        minWidth: 20,
        alignItems: 'center',
        paddingHorizontal: 6,
        borderRadius: 999,
    },
    countFolded: {
        backgroundColor: theme.colors.text.secondary,
    },
    countText: {
        fontSize: 11,
        lineHeight: 17,
        fontVariant: ['tabular-nums'],
        color: theme.colors.text.secondary,
    },
    countTextFolded: {
        color: theme.colors.background.canvas,
    },
    selectedRing: {
        position: 'absolute',
        top: -4,
        right: -4,
        bottom: -4,
        left: -4,
        borderWidth: 2,
        borderColor: theme.colors.focus.ring,
    },
    // In dense rows a wider one would touch the names above and below.
    selectedRingDense: {
        top: -2,
        right: -2,
        bottom: -2,
        left: -2,
    },
    add: {
        position: 'absolute',
        zIndex: 2,
        width: ADD_BUTTON_SIZE,
        height: ADD_BUTTON_SIZE,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 2,
        borderColor: theme.colors.background.canvas,
        borderRadius: ADD_BUTTON_SIZE / 2,
        backgroundColor: theme.colors.button.primary.background,
    },
    addIcon: {
        color: theme.colors.button.primary.tint,
    },
    addInsideRight: {
        top: '50%',
        right: -16,
        marginTop: -ADD_BUTTON_SIZE / 2,
    },
    addInsideLeft: {
        top: '50%',
        left: -16,
        marginTop: -ADD_BUTTON_SIZE / 2,
    },
    // One more beside this one goes on the wire between it and the next, where it covers no name.
    addBelowRight: {
        bottom: -ADD_BUTTON_SIZE / 2,
        left: -ADD_BUTTON_REACH - ADD_BUTTON_SIZE / 2,
    },
    addBelowLeft: {
        bottom: -ADD_BUTTON_SIZE / 2,
        right: -ADD_BUTTON_REACH - ADD_BUTTON_SIZE / 2,
    },
    addUnder: {
        bottom: -16,
        left: '50%',
        marginLeft: -ADD_BUTTON_SIZE / 2,
    },
}));

const CARD_RADIUS = [13, 11, 9] as const;

/** One item of the map: what it is called, what it is for, and whether it is there, to do or done. */
export const ProjectMapCard = React.memo(function ProjectMapCard(props: Readonly<{
    node: ProjectMapNode;
    /** 0 is the project itself. */
    depth: number;
    side: ProjectMapSide;
}>) {
    const { node, depth } = props;
    const styles = stylesheet;
    const controller = useProjectMapController();
    const { stacked, namesOnly, dense, cards, lastPress } = useProjectMapCanvas();
    const isSelected = useProjectMap((state) => state.selectedId === node.id);
    const isNaming = useProjectMap((state) => state.namingId === node.id);
    const isFolded = useProjectMap((state) => state.foldedIds.has(node.id));
    const isTabStop = useProjectMap((state) => (state.selectedId ?? state.doc.root.id) === node.id);
    const isUpdated = useProjectMap((state) => state.updated?.ids.has(node.id) ?? false);
    const editable = useProjectMap((state) => state.editable);
    const folderName = useProjectMapFolderName();
    const byKeyboard = useIsKeyboardModality();
    const [focused, setFocused] = React.useState(false);

    const { id } = node;
    const setCard = React.useCallback((card: View | null) => {
        if (card) cards.set(id, card);
        else cards.delete(id);
    }, [cards, id]);

    const isProject = depth === 0;
    const kind = isProject ? 'have' : node.kind;
    const title = projectMapItemTitle(node, isProject ? folderName : undefined);
    const inside = isProject ? 0 : projectMapItemsInside(node);
    const radius = CARD_RADIUS[Math.min(depth, 2)];

    const press = (event?: GestureResponderEvent) => {
        // When it was pressed, which a phone says in the native event only: the second press may have waited until the
        // first one had opened the panel.
        const at = event?.nativeEvent?.timestamp ?? event?.timeStamp ?? Date.now();
        const x = event?.nativeEvent?.pageX ?? NaN;
        const y = event?.nativeEvent?.pageY ?? NaN;
        const last = lastPress.current;
        const isAgain = last !== null && Math.abs(at - last.at) < RENAME_PRESS_MS && Math.hypot(x - last.x, y - last.y) < SAME_SPOT_PX;
        // The first press may have moved another card to that spot: both were for the one that was there.
        const pressedId = isAgain ? last.id : id;
        lastPress.current = { id: pressedId, at, x, y };
        if (isAgain) controller.startNaming(pressedId);
        else controller.select(id);
    };

    return (
        <View style={[styles.place, stacked ? null : styles.placeInRow, isSelected ? styles.placeSelected : null]}>
            <Pressable
                ref={setCard}
                testID={`project-map-item:${title}`}
                role="treeitem"
                accessibilityLabel={[
                    title,
                    ...(kind === 'have' ? [] : [t(`projectMap.item.${kind}`)]),
                    ...(isUpdated ? [t('projectMap.update.item')] : []),
                ].join(', ')}
                aria-selected={isSelected}
                aria-expanded={inside > 0 ? !isFolded : undefined}
                {...(Platform.OS === 'web' ? { 'aria-level': depth + 1, tabIndex: isTabStop ? 0 : -1 } : null)}
                onPress={press}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                style={[
                    styles.card,
                    depth === 1 ? styles.topCard : null,
                    isProject ? styles.projectCard : null,
                    dense && !isProject ? (depth === 1 ? styles.denseTopCard : styles.denseCard) : null,
                    kind === 'todo' ? styles.todoCard : null,
                    kind === 'done' ? styles.doneCard : null,
                    stacked ? styles.stackedCard : null,
                    WEB_CARD_STYLE,
                ]}
            >
                <View style={styles.line}>
                    {kind === 'todo' ? <View style={styles.todoMark} /> : null}
                    {kind === 'done' ? <Icon name="check" size={13} color={styles.doneMark.color} /> : null}
                    {isNaming ? (
                        <NameInput id={id} name={node.name} stacked={stacked} />
                    ) : (
                        <Text style={[styles.name, depth === 1 ? styles.topName : null, isProject ? styles.projectName : null]}>
                            {title}
                        </Text>
                    )}
                    {isUpdated ? <StatusDot testID={`project-map-updated:${title}`} color={styles.updatedMark.color} /> : null}
                    {inside > 0 && !isNaming ? (
                        <Pressable
                            testID={`project-map-fold:${title}`}
                            role="button"
                            accessibilityLabel={t(isFolded ? 'projectMap.item.unfold' : 'projectMap.item.fold', { count: inside })}
                            {...(Platform.OS === 'web' ? { tabIndex: -1 } : null)}
                            hitSlop={stacked ? 14 : 4}
                            onPress={() => controller.toggleFold(id)}
                            style={[styles.count, isFolded ? styles.countFolded : null]}
                        >
                            <Text style={[styles.countText, isFolded ? styles.countTextFolded : null]}>{inside}</Text>
                        </Pressable>
                    ) : null}
                </View>
                {node.desc && !namesOnly ? (
                    <Text style={[styles.about, isProject ? styles.projectAbout : null]}>{node.desc}</Text>
                ) : null}
            </Pressable>
            {isSelected ? (
                <View
                    pointerEvents="none"
                    style={[styles.selectedRing, { borderRadius: radius + 4 }, dense && depth > 1 ? styles.selectedRingDense : null]}
                />
            ) : null}
            {byKeyboard && focused && !isSelected ? <FocusRing visible radius={radius} /> : null}
            {isSelected && editable && !isNaming && !stacked ? (
                <>
                    <AddButton
                        testID="project-map-add-inside"
                        label={t('projectMap.item.addInside')}
                        onPress={() => controller.addInside(id)}
                        style={isProject ? styles.addUnder : props.side === 'left' ? styles.addInsideLeft : styles.addInsideRight}
                    />
                    {isProject ? null : (
                        <AddButton
                            testID="project-map-add-below"
                            label={t('projectMap.item.addBelow')}
                            onPress={() => controller.addBelow(id)}
                            style={props.side === 'left' ? styles.addBelowLeft : styles.addBelowRight}
                        />
                    )}
                </>
            ) : null}
        </View>
    );
});

/** The name of a card while it is typed. The box keeps the letters as they are typed; the map takes them tidied. */
function NameInput(props: Readonly<{ id: string; name: string; stacked: boolean }>) {
    const { id, stacked } = props;
    const styles = stylesheet;
    const controller = useProjectMapController();
    const [nameBefore] = React.useState(props.name);
    return (
        <TextInput
            testID="project-map-name-input"
            accessibilityLabel={t('projectMap.item.name')}
            autoFocus
            selectTextOnFocus
            defaultValue={nameBefore}
            placeholder={t('projectMap.item.newName')}
            onChangeText={controller.typeName}
            onSubmitEditing={() => controller.finishNaming(true)}
            onBlur={() => {
                // Another window is used for a moment, to copy something say: the typing goes on after that.
                if (readHostWindowFocus() === false) return;
                // Tab goes on to a new item: by then the name being typed is another card's.
                if (controller.store.getState().namingId === id) controller.finishNaming(true);
            }}
            style={[styles.nameInput, stacked ? styles.nameInputStacked : null]}
        />
    );
}

function AddButton(props: Readonly<{ testID: string; label: string; onPress: () => void; style: ViewStyle }>) {
    const styles = stylesheet;
    return (
        <Pressable
            testID={props.testID}
            role="button"
            accessibilityLabel={props.label}
            {...(Platform.OS === 'web' ? { tabIndex: -1 } : null)}
            hitSlop={6}
            onPress={props.onPress}
            style={[styles.add, props.style, WEB_CARD_STYLE]}
        >
            <Icon name="plus" size={12} color={styles.addIcon.color} />
        </Pressable>
    );
}
