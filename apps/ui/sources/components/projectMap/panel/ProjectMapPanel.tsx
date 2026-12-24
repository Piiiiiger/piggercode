import * as React from 'react';
import { View, type ScrollView } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { KeyboardAwareScrollView } from '@/components/ui/keyboardAvoidance/KeyboardAwareScrollView';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { linesOffTheProjectMap } from '@/sync/domains/projectMap/projectMapFile';
import { t } from '@/text';

import { useProjectMap } from '../projectMapContext';
import { ProjectMapItemEditor } from './ProjectMapItemEditor';
import { ProjectMapPromptActions, ProjectMapPromptSection, useProjectMapSelectedPrompt } from './ProjectMapPromptPanel';

const stylesheet = StyleSheet.create((theme) => ({
    panel: {
        flex: 1,
        minHeight: 0,
        backgroundColor: theme.colors.surface.base,
    },
    scroll: {
        flex: 1,
    },
    section: {
        paddingVertical: 16,
        paddingHorizontal: 18,
        gap: 8,
    },
    nextSection: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    title: {
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    step: {
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.text.primary,
    },
    quiet: {
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.secondary,
    },
    actions: {
        paddingVertical: 10,
        paddingHorizontal: 18,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
}));

export type ProjectMapPanelProps = Readonly<{
    stacked: boolean;
    nameField: React.Ref<{ focus: () => void }>;
    onOpenSession: (prompt: string) => void;
}>;

/** Beside (or under) the map: the chosen item, and the prompt that comes out of it. */
export function ProjectMapPanel(props: ProjectMapPanelProps) {
    const styles = stylesheet;
    const selectedId = useProjectMap((state) => state.selectedId);
    const doc = useProjectMap((state) => state.doc);
    const offMap = React.useMemo(() => linesOffTheProjectMap(doc), [doc]);
    const selected = useProjectMapSelectedPrompt();
    const scroll = React.useRef<ScrollView>(null);
    // Another item is shown from its beginning, however far down the last one was read.
    React.useEffect(() => {
        scroll.current?.scrollTo({ y: 0, animated: false });
    }, [selectedId]);
    return (
        <View testID="project-map-panel" style={styles.panel}>
            <KeyboardAwareScrollView ref={scroll} style={styles.scroll} keyboardShouldPersistTaps="handled">
                <View style={styles.section}>
                    {selectedId !== null ? (
                        <ProjectMapItemEditor key={selectedId} itemId={selectedId} stacked={props.stacked} nameField={props.nameField} />
                    ) : (
                        <>
                            <Text style={styles.title}>{t('projectMap.guide.title')}</Text>
                            <Text style={styles.step}>1. {t('projectMap.guide.look')}</Text>
                            <Text style={styles.step}>2. {t('projectMap.guide.add')}</Text>
                            <Text style={styles.step}>3. {t('projectMap.guide.send')}</Text>
                        </>
                    )}
                </View>
                <View style={[styles.section, styles.nextSection]}>
                    <ProjectMapPromptSection selected={selected} />
                    {offMap > 0 ? <Text style={styles.quiet}>{t('projectMap.notice.offMap', { count: offMap })}</Text> : null}
                </View>
            </KeyboardAwareScrollView>
            {selected.prompt ? (
                <View style={styles.actions}>
                    <ProjectMapPromptActions prompt={selected.prompt} onOpenSession={props.onOpenSession} />
                </View>
            ) : null}
        </View>
    );
}
