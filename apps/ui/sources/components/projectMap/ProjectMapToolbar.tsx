import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { countProjectMapKinds } from '@/sync/domains/projectMap/projectMapEdits';
import { t } from '@/text';

import { projectMapItemTitle, useProjectMap, useProjectMapController, useProjectMapFolderName } from './projectMapContext';

const stylesheet = StyleSheet.create((theme) => ({
    bar: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 16,
        rowGap: 8,
        paddingVertical: 8,
        paddingHorizontal: 16,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    about: {
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 160,
    },
    line: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        columnGap: 10,
    },
    name: {
        fontSize: 15,
        lineHeight: 22,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    quiet: {
        fontSize: 12,
        lineHeight: 18,
        fontVariant: ['tabular-nums'],
        color: theme.colors.text.secondary,
    },
    path: {
        fontSize: 11,
        lineHeight: 16,
        color: theme.colors.text.secondary,
        ...Typography.mono(),
    },
    tools: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
}));

export type ProjectMapToolbarProps = Readonly<{
    /** Where the file is, as the user would say it. */
    place: string;
    stacked: boolean;
    namesOnly: boolean;
    onNamesOnlyChange: (namesOnly: boolean) => void;
    onOpenText: () => void;
}>;

export function ProjectMapToolbar(props: ProjectMapToolbarProps) {
    const styles = stylesheet;
    const controller = useProjectMapController();
    const root = useProjectMap((state) => state.doc.root);
    const canUndo = useProjectMap((state) => state.canUndo);
    const canRedo = useProjectMap((state) => state.canRedo);
    const save = useProjectMap((state) => state.save.kind);
    const folderName = useProjectMapFolderName();
    const counts = React.useMemo(() => countProjectMapKinds(root), [root]);
    return (
        <View style={styles.bar}>
            <View style={styles.about}>
                <View style={styles.line}>
                    <Text style={styles.name}>{projectMapItemTitle(root, folderName)}</Text>
                    <Text testID="project-map-counts" style={styles.quiet}>{t('projectMap.counts', counts)}</Text>
                    <Text testID="project-map-save-state" accessibilityLiveRegion="polite" style={styles.quiet}>
                        {save === 'saving' ? t('projectMap.saving') : save === 'saved' ? t('projectMap.saved') : ''}
                    </Text>
                </View>
                <Text testID="project-map-place" numberOfLines={1} ellipsizeMode="middle" style={styles.path}>{props.place}</Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.tools}>
                <ToolbarButton testID="project-map-undo" label={t('projectMap.undo')} disabled={!canUndo} onPress={controller.undo} />
                <ToolbarButton testID="project-map-redo" label={t('projectMap.redo')} disabled={!canRedo} onPress={controller.redo} />
                {props.stacked ? null : (
                    <ToolbarButton
                        testID="project-map-names-only"
                        label={t('projectMap.namesOnly')}
                        active={props.namesOnly}
                        onPress={() => props.onNamesOnlyChange(!props.namesOnly)}
                    />
                )}
                <ToolbarButton testID="project-map-open-text" label={t('projectMap.asText')} onPress={props.onOpenText} />
            </ScrollView>
        </View>
    );
}
