import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { useProjectMap, useProjectMapController } from './projectMapContext';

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
    row: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        gap: 8,
    },
    icon: {
        color: theme.colors.text.secondary,
    },
}));

export type ProjectMapStartProps = Readonly<{
    /** Where the file would be, as the user would say it. */
    place: string;
    /** Asks an agent to write the map; true once the project is ready for it. */
    onGenerate: () => Promise<boolean>;
    onSeeEarlier: () => void;
}>;

/** What the page shows while there is no map to show. */
export function ProjectMapStart(props: ProjectMapStartProps) {
    const { place, onGenerate, onSeeEarlier } = props;
    const styles = stylesheet;
    const controller = useProjectMapController();
    const phase = useProjectMap((state) => state.phase);
    const failure = useProjectMap((state) => state.failure);
    const hasEarlier = useProjectMap((state) => state.earlier !== null);
    const [prepared, setPrepared] = React.useState(false);

    if (phase === 'loading') {
        return <View testID="project-map-loading" style={styles.page}><ActivitySpinner /></View>;
    }
    const icon = <Icon name={phase === 'nothing' ? 'graph' : 'warning'} size={ICON_SIZE.xl} color={styles.icon.color} />;
    const seeEarlier = hasEarlier ? (
        <>
            <Text style={styles.hint}>{t('projectMap.start.deletedBody')}</Text>
            <ToolbarButton testID="project-map-see-earlier" size="md" label={t('projectMap.notice.seeEarlier')} onPress={onSeeEarlier} />
        </>
    ) : null;
    return (
        <ScrollView contentContainerStyle={styles.page}>
            {phase === 'nothing' ? (
                <EmptyState
                    testID="project-map-none"
                    icon={icon}
                    title={t('projectMap.start.noneTitle')}
                    subtitle={t('projectMap.start.noneBody', { path: place })}
                    action={(
                        <View style={styles.actions}>
                            <RoundButton
                                testID="project-map-generate"
                                size="small"
                                title={t('projectMap.start.generate')}
                                action={async () => { if (await onGenerate()) setPrepared(true); }}
                            />
                            {prepared ? (
                                <>
                                    <Text testID="project-map-prepared" style={styles.hint}>{t('projectMap.start.prepared')}</Text>
                                    <ToolbarButton
                                        testID="project-map-look-again"
                                        size="md"
                                        label={t('projectMap.start.lookAgain')}
                                        onPress={() => { void controller.reread(); }}
                                    />
                                </>
                            ) : <Text style={styles.hint}>{t('projectMap.start.generateHint')}</Text>}
                            {seeEarlier}
                        </View>
                    )}
                />
            ) : (
                <EmptyState
                    testID={`project-map-${phase === 'failed' ? 'failed' : 'broken'}`}
                    icon={icon}
                    title={t(phase === 'failed' ? 'projectMap.start.failedTitle' : 'projectMap.start.brokenTitle')}
                    subtitle={phase === 'failed' ? failure : t('projectMap.start.brokenBody', { path: place })}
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
