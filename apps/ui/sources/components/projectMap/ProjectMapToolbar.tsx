import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { PROJECT_MAP_GENERATION_ERROR_CODES as CODE } from '@piggercode/protocol';
import { countProjectMapKinds } from '@/sync/domains/projectMap/projectMapEdits';
import { useSetting } from '@/sync/domains/state/storage';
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
    retry: {
        color: theme.colors.text.link,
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

/** Why the map could not be updated. The codes are the daemon's, and `ProjectMapNoAnswer` when it gave no answer. */
function whyNotUpdated(errorCode: string): string {
    switch (errorCode) {
        case CODE.noAccount: return t('projectMap.update.because.noAccount');
        case CODE.usageLimit: return t('projectMap.update.because.usageLimit');
        case CODE.changesUnreadable: return t('projectMap.update.because.changesUnreadable');
        case CODE.folderUnavailable: return t('projectMap.update.because.folderUnavailable');
        case CODE.writeFailed: return t('projectMap.update.because.writeFailed');
        case 'notTaken': return t('projectMap.update.because.outdated');
        case 'unanswered': return t('projectMap.update.because.unanswered');
        default: return t('projectMap.update.because.failed');
    }
}

/** The newest there is to say of the map: about what was changed here, or about how it goes with its project. */
function ProjectMapStatus() {
    const styles = stylesheet;
    const controller = useProjectMapController();
    const isUpdating = useSetting('projectMapAutoUpdate');
    const save = useProjectMap((state) => state.save.kind);
    const fit = useProjectMap((state) => state.fit);
    const updated = useProjectMap((state) => state.updated?.count ?? 0);

    let status = '';
    let retry = false;
    if (save === 'saving') status = t('projectMap.saving');
    else if (save === 'saved') status = t('projectMap.saved');
    else if (isUpdating && fit.kind === 'looking') status = t('projectMap.update.looking');
    else if (isUpdating && fit.kind === 'failed') {
        retry = fit.errorCode !== CODE.agentsNotHosted;
        status = retry ? t('projectMap.update.failed', { reason: whyNotUpdated(fit.errorCode) }) : t('projectMap.update.agentsNotHosted');
    } else if (updated > 0) status = t('projectMap.update.done', { count: updated });
    else if (isUpdating && fit.kind === 'right') status = t('projectMap.update.right');
    return (
        <>
            <Text testID="project-map-status" accessibilityLiveRegion="polite" style={styles.quiet}>{status}</Text>
            {retry ? (
                <Pressable testID="project-map-update-retry" role="button" hitSlop={8} onPress={() => { void controller.update(); }}>
                    <Text style={[styles.quiet, styles.retry]}>{t('projectMap.update.retry')}</Text>
                </Pressable>
            ) : null}
        </>
    );
}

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
    const folderName = useProjectMapFolderName();
    const counts = React.useMemo(() => countProjectMapKinds(root), [root]);
    return (
        <View style={styles.bar}>
            <View style={styles.about}>
                <View style={styles.line}>
                    <Text style={styles.name}>{projectMapItemTitle(root, folderName)}</Text>
                    <Text testID="project-map-counts" style={styles.quiet}>{t('projectMap.counts', counts)}</Text>
                    <ProjectMapStatus />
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
