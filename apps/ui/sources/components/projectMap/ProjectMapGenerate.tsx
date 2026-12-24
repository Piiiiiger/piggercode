import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    PROJECT_MAP_AGENT_IDS,
    PROJECT_MAP_GENERATION_ERROR_CODES as CODE,
    type ProjectMapAgentId,
    type ProjectMapGenerationV1,
} from '@piggercode/protocol';

import { getAgentCore } from '@/agents/catalog/catalog';
import { useInstalledAgentClis } from '@/components/sessions/shell/explorer/useInstalledAgentClis';
import { formatWorkingElapsed } from '@/components/sessions/workState/runningTurnClock';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { useNowMs } from '@/hooks/time/useNowMs';
import { useSetting, type SessionExplorerMachineSummary } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { useProjectMapController } from './projectMapContext';
import { isProjectMapUnderWay, useProjectMapGeneration, type ProjectMapGenerationTrouble } from './useProjectMapGeneration';

const stylesheet = StyleSheet.create((theme) => ({
    actions: {
        alignItems: 'center',
        gap: 12,
        width: '100%',
        maxWidth: 420,
    },
    choice: {
        width: '100%',
        maxWidth: 300,
    },
    /** Room for two lines: the next path does not push the button down. */
    lookingAt: {
        minHeight: 36,
        fontSize: 13,
        lineHeight: 18,
        textAlign: 'center',
        color: theme.colors.text.secondary,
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

const isProjectMapAgent = (agentId: string | null | undefined): agentId is ProjectMapAgentId => (
    (PROJECT_MAP_AGENT_IDS as readonly string[]).includes(agentId ?? '')
);
const nameOf = (agentId: ProjectMapAgentId): string => t(getAgentCore(agentId).displayNameKey);

/** Who writes it: whom the user chose, else the agent of the session beside, else the one used last; of those the computer has. */
function useProjectMapAgent(machine: SessionExplorerMachineSummary | undefined, sessionAgentId: string | null, isLookedAt: boolean) {
    const { serverId } = useProjectMapController().target;
    const machines = React.useMemo(() => (machine ? [machine] : []), [machine]);
    const { installed, detect } = useInstalledAgentClis({ serverId, machines });
    React.useEffect(() => { if (isLookedAt) detect(); }, [detect, isLookedAt]);

    const lastUsed = useSetting('lastUsedAgent');
    const [chosen, choose] = React.useState<ProjectMapAgentId | null>(null);
    const choices = installed.filter(isProjectMapAgent);
    const agentId = [chosen, sessionAgentId, lastUsed].filter(isProjectMapAgent)
        .find((wanted) => choices.length === 0 || choices.includes(wanted)) ?? choices[0] ?? PROJECT_MAP_AGENT_IDS[0];
    return { agentId, choices, choose };
}

type Problem = Readonly<{ title: string; body: string }>;

function whyItFailed({ agentId, errorCode }: ProjectMapGenerationV1): string {
    switch (errorCode) {
        case CODE.folderGone: return t('projectMap.start.folderGone');
        case CODE.folderUnavailable: return t('projectMap.generate.because.folderUnavailable');
        case CODE.mapExists: return t('projectMap.generate.because.mapExists');
        case CODE.mapElsewhere: return t('projectMap.generate.because.mapElsewhere');
        case CODE.agentsNotHosted: return t('projectMap.generate.noAgentsBody');
        case CODE.noAccount: return t('projectMap.generate.because.noAccount', { agent: nameOf(agentId) });
        case CODE.usageLimit: return t('projectMap.generate.because.usageLimit', { agent: nameOf(agentId) });
        case CODE.notAMap: return t('projectMap.generate.because.notAMap', { agent: nameOf(agentId) });
        case CODE.writeFailed: return t('projectMap.generate.because.writeFailed');
        default: return t('projectMap.generate.because.failed', { agent: nameOf(agentId) });
    }
}

function problemWith(
    generation: ProjectMapGenerationV1 | null,
    trouble: ProjectMapGenerationTrouble | null,
    isOnline: boolean,
): Problem | null {
    if (trouble === 'interrupted') return { title: t('projectMap.generate.interruptedTitle'), body: t('projectMap.generate.interruptedBody') };
    if (trouble === 'notTaken' && isOnline) return { title: t('projectMap.generate.outdatedTitle'), body: t('projectMap.generate.outdatedBody') };
    if (trouble) return { title: t('projectMap.generate.outOfReachTitle'), body: t('projectMap.generate.outOfReachBody') };
    return generation?.state === 'failed' ? { title: t('projectMap.generate.failedTitle'), body: whyItFailed(generation) } : null;
}

export type ProjectMapGenerateProps = Readonly<{
    /** Where the file would be, as the user would say it. */
    place: string;
    /** The project's computer, as far as this app knows it. */
    machine: SessionExplorerMachineSummary | undefined;
    sessionAgentId: string | null;
    isLookedAt: boolean;
    /** What else there is to do here. */
    children?: React.ReactNode;
}>;

/** The page of a project that has no map: has an AI write one, on the project's own computer, and shows how that goes. */
export function ProjectMapGenerate(props: ProjectMapGenerateProps) {
    const { machine, isLookedAt } = props;
    const styles = stylesheet;
    const { heard, start, stop } = useProjectMapGeneration(isLookedAt, `${machine?.online}:${machine?.daemonStateVersion}`);
    const { agentId, choices, choose } = useProjectMapAgent(machine, props.sessionAgentId, isLookedAt);

    if (!heard) return <ActivitySpinner />;
    const { generation, atMs, trouble } = heard;
    if (isProjectMapUnderWay(generation)) {
        const isStopping = generation.state === 'stopping';
        return (
            <EmptyState
                testID="project-map-under-way"
                icon={<ActivitySpinner />}
                title={t('projectMap.generate.title', { agent: nameOf(generation.agentId) })}
                subtitle={<Elapsed sinceMs={atMs - generation.elapsedMs} />}
                action={(
                    <View style={styles.actions}>
                        <Text testID="project-map-looking-at" numberOfLines={2} style={styles.lookingAt}>
                            {generation.lookingAt
                                ? t('projectMap.generate.lookingAt', { path: generation.lookingAt })
                                : t('projectMap.generate.lookingAround')}
                        </Text>
                        <ToolbarButton
                            testID="project-map-stop"
                            size="md"
                            label={t(isStopping ? 'projectMap.generate.stopping' : 'projectMap.generate.stop')}
                            disabled={isStopping}
                            onPress={() => { void stop(); }}
                        />
                        <Text style={styles.hint}>{t(trouble ? 'projectMap.generate.outOfReach' : 'projectMap.generate.canLeave')}</Text>
                    </View>
                )}
            />
        );
    }

    const runsAgents = machine?.agentsHosted !== false;
    const problem = runsAgents
        ? problemWith(generation, trouble, machine?.online !== false)
        : { title: t('projectMap.generate.noAgentsTitle'), body: t('projectMap.generate.noAgentsBody') };
    return (
        <EmptyState
            testID={problem ? 'project-map-problem' : 'project-map-none'}
            icon={<Icon name={problem && runsAgents ? 'warning' : 'graph'} size={ICON_SIZE.xl} color={styles.icon.color} />}
            title={problem?.title ?? t('projectMap.start.noneTitle')}
            subtitle={problem?.body ?? t('projectMap.start.noneBody', { path: props.place })}
            action={(
                <View style={styles.actions}>
                    {runsAgents ? (
                        <>
                            {choices.length > 1 ? (
                                <View style={styles.choice} accessibilityLabel={t('projectMap.generate.who')}>
                                    <SegmentedTabBar
                                        testIDPrefix="project-map-agent"
                                        tabs={choices.map((id) => ({ id, label: nameOf(id) }))}
                                        activeTabId={agentId}
                                        onSelectTab={choose}
                                    />
                                </View>
                            ) : null}
                            <RoundButton
                                testID="project-map-generate"
                                size="small"
                                title={t(problem ? 'projectMap.notice.retry' : 'projectMap.start.generate')}
                                action={() => start(agentId)}
                            />
                            <Text style={styles.hint}>{t('projectMap.generate.hint', { agent: nameOf(agentId) })}</Text>
                        </>
                    ) : null}
                    {props.children}
                </View>
            )}
        />
    );
}

/** How long it has been, counting on between two answers; only this renders again as it ticks. */
function Elapsed({ sinceMs }: Readonly<{ sinceMs: number }>) {
    return <>{formatWorkingElapsed(useNowMs(1_000) - sinceMs)}</>;
}
