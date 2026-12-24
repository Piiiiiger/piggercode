import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { useProjectMap, useProjectMapController } from './projectMapContext';
import { ProjectMapGenerate, type ProjectMapGenerateProps } from './ProjectMapGenerate';

const stylesheet = StyleSheet.create((theme) => ({
    page: {
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
    },
    actions: {
        alignItems: 'center',
        gap: 12,
        maxWidth: 420,
    },
    hint: {
        fontSize: 12,
        lineHeight: 18,
        textAlign: 'center',
        color: theme.colors.text.secondary,
    },
    icon: {
        color: theme.colors.text.secondary,
    },
}));

export type ProjectMapStartProps = Omit<ProjectMapGenerateProps, 'children'> & Readonly<{ onSeeEarlier: () => void }>;

/** What the page shows while there is no map to show. */
export function ProjectMapStart(props: ProjectMapStartProps) {
    const { onSeeEarlier, ...generate } = props;
    const styles = stylesheet;
    const controller = useProjectMapController();
    const phase = useProjectMap((state) => state.phase);
    const failure = useProjectMap((state) => state.failure);
    const hasEarlier = useProjectMap((state) => state.earlier !== null);

    if (phase === 'loading') {
        return <View testID="project-map-loading" style={styles.page}><ActivitySpinner /></View>;
    }
    const seeEarlier = hasEarlier ? (
        <>
            <Text style={styles.hint}>{t('projectMap.start.deletedBody')}</Text>
            <ToolbarButton testID="project-map-see-earlier" size="md" label={t('projectMap.notice.seeEarlier')} onPress={onSeeEarlier} />
        </>
    ) : null;
    return (
        <ScrollView contentContainerStyle={styles.page}>
            {phase === 'nothing' ? (
                <ProjectMapGenerate {...generate}>{seeEarlier}</ProjectMapGenerate>
            ) : (
                <EmptyState
                    testID={`project-map-${phase === 'failed' ? 'failed' : 'broken'}`}
                    icon={<Icon name="warning" size={ICON_SIZE.xl} color={styles.icon.color} />}
                    title={t(phase === 'failed' ? 'projectMap.start.failedTitle' : 'projectMap.start.brokenTitle')}
                    subtitle={phase === 'failed' ? failure : t('projectMap.start.brokenBody', { path: generate.place })}
                    action={(
                        <View style={styles.actions}>
                            <ToolbarButton
                                testID="project-map-open-again"
                                size="md"
                                label={t('projectMap.notice.retry')}
                                onPress={() => { void controller.open(); }}
                            />
                            {seeEarlier}
                        </View>
                    )}
                />
            )}
        </ScrollView>
    );
}
