import * as React from 'react';
import { Platform, View, type ScrollView } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconAction } from '@/components/ui/buttons/IconAction';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { KeyboardAwareScrollView } from '@/components/ui/keyboardAvoidance/KeyboardAwareScrollView';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { projectMapTrail } from '@/sync/domains/projectMap/projectMapEdits';
import { t } from '@/text';

import { RENAME_PRESS_MS } from '../map/ProjectMapCard';
import { projectMapItemTitle, useProjectMap, useProjectMapFolderName } from '../projectMapContext';
import { ProjectMapItemEditor } from './ProjectMapItemEditor';
import { PROJECT_MAP_PANEL_LOW } from './projectMapPanelPlace';
import { ProjectMapPromptActions, ProjectMapPromptSection, useProjectMapScopedPrompt } from './ProjectMapPromptPanel';

const stylesheet = StyleSheet.create((theme) => ({
    // As high as what is in it, and no higher than its place allows: then the middle scrolls.
    panel: {
        flexShrink: 1,
        minHeight: 0,
    },
    head: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingTop: 8,
        paddingLeft: 16,
        paddingRight: 8,
    },
    /** The line of the head that gives way to the button beside it. */
    headText: {
        flex: 1,
        minWidth: 0,
    },
    where: {
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.secondary,
    },
    title: {
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    scroll: {
        flexGrow: 0,
        flexShrink: 1,
    },
    section: {
        paddingTop: 6,
        paddingBottom: 16,
        paddingHorizontal: 16,
        gap: 10,
    },
    nextSection: {
        paddingTop: 14,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    actions: {
        paddingVertical: 10,
        paddingHorizontal: 16,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
}));

/** What is above the item on the map, from the project down. */
function useProjectMapItemPlace(itemId: string | null): string {
    const root = useProjectMap((state) => state.doc.root);
    const folderName = useProjectMapFolderName();
    if (itemId === null) return '';
    const above = projectMapTrail(root, itemId).slice(0, -1);
    if (above.length === 0) return t('projectMap.item.wholeProject');
    return above.map((node, index) => projectMapItemTitle(node, index === 0 ? folderName : undefined)).join(' › ');
}

/** While an input method is choosing characters, Escape belongs to it (Safari says 229 instead). */
export const closesProjectMapPanel = (event: React.KeyboardEvent<HTMLElement>) => (
    event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229
);

export type ProjectMapPanelProps = Readonly<{
    stacked: boolean;
    /** The to-dos that are not to go into a prompt. */
    leftOut: ReadonlySet<string>;
    onToggleLeftOut: (id: string) => void;
    onClose: () => void;
    onOpenSession: (prompt: string) => void;
}>;

/** The chosen item and the prompt that comes out of it, or with nothing chosen the prompt of the whole map. */
export function ProjectMapPanel(props: ProjectMapPanelProps) {
    const { leftOut, onClose } = props;
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const selectedId = useProjectMap((state) => state.selectedId);
    const place = useProjectMapItemPlace(selectedId);
    const { todos, prompt } = useProjectMapScopedPrompt(selectedId, leftOut);
    const scroll = React.useRef<ScrollView>(null);
    // Another item is shown from its beginning, however far down the last one was read.
    React.useEffect(() => {
        scroll.current?.scrollTo({ y: 0, animated: false });
    }, [selectedId]);
    // It may have come to where the second press of a double one on a card goes, which is not meant for it.
    const [takesPresses, setTakesPresses] = React.useState(false);
    React.useEffect(() => {
        const timer = setTimeout(() => setTakesPresses(true), RENAME_PRESS_MS);
        return () => clearTimeout(timer);
    }, []);
    // A field keeps its keys to itself: this one is taken on its way there.
    const handleKey = (event: React.KeyboardEvent<HTMLElement>) => {
        if (!closesProjectMapPanel(event)) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
    };
    // With little room all of it scrolls, not only the middle: nothing would be left of that.
    const [isLow, setIsLow] = React.useState(false);
    const head = (
        <View style={styles.head}>
            {selectedId === null
                ? <Text style={[styles.title, styles.headText]}>{t('projectMap.send.title')}</Text>
                : <Text numberOfLines={2} style={[styles.where, styles.headText]}>{place}</Text>}
            <IconAction testID="project-map-panel-close" size="sm" hitSlop={8} accessibilityLabel={t('common.close')} onPress={onClose}>
                <Icon name="x" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            </IconAction>
        </View>
    );
    const actions = prompt ? (
        <View style={styles.actions}>
            <ProjectMapPromptActions prompt={prompt} onOpenSession={props.onOpenSession} />
        </View>
    ) : null;
    return (
        <View
            testID="project-map-panel"
            pointerEvents={takesPresses ? 'auto' : 'none'}
            style={styles.panel}
            onLayout={({ nativeEvent }) => setIsLow(nativeEvent.layout.height < PROJECT_MAP_PANEL_LOW)}
            {...(Platform.OS === 'web' ? { onKeyDownCapture: handleKey } : null)}
        >
            {isLow ? null : head}
            <KeyboardAwareScrollView ref={scroll} testID="project-map-panel-scroll" style={styles.scroll} keyboardShouldPersistTaps="handled">
                {isLow ? head : null}
                {selectedId === null ? null : (
                    <View style={styles.section}>
                        <ProjectMapItemEditor key={selectedId} itemId={selectedId} stacked={props.stacked} />
                    </View>
                )}
                {selectedId === null || todos.length > 0 ? (
                    <View testID="project-map-prompt-section" style={[styles.section, selectedId === null ? null : styles.nextSection]}>
                        {selectedId === null ? null : <Text style={styles.title}>{t('projectMap.send.title')}</Text>}
                        <ProjectMapPromptSection todos={todos} leftOut={leftOut} onToggleLeftOut={props.onToggleLeftOut} prompt={prompt} />
                    </View>
                ) : null}
                {isLow ? actions : null}
            </KeyboardAwareScrollView>
            {isLow ? null : actions}
        </View>
    );
}
