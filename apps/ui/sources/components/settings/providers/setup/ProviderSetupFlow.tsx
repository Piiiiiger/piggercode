import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { useUnistyles } from 'react-native-unistyles';

import { AGENT_IDS, getAgentCore, type AgentId } from '@/agents/catalog/catalog';
import { isAgentOffered } from '@/agents/catalog/enabled';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { usePrimaryMachineFromActiveSelection } from '@/components/settings/server/hooks/usePrimaryMachineFromActiveSelection';
import { ActionCard } from '@/components/ui/cards/ActionCard';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useCLIDetection } from '@/hooks/auth/useCLIDetection';
import { Modal } from '@/modal';
import { useMachine } from '@/sync/domains/state/storage';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { useProviderCliInstallQueue, type ProviderCliInstallStatus } from './useProviderCliInstallQueue';
import { Icon } from '@/components/ui/icons/Icon';

function listDefaultProviderIds(): AgentId[] {
    return AGENT_IDS.filter((agentId) => isAgentOffered(agentId));
}

function buildInstallDetail(status: ProviderCliInstallStatus): string | undefined {
    if (status === 'queued') return t('settingsProviders.cliInstaller.queued');
    if (status === 'installing') return t('settingsProviders.cliInstaller.installing');
    if (status === 'installed') return t('settingsProviders.cliInstaller.installed');
    if (status === 'failed') return t('settingsProviders.cliInstaller.installFailed');
    return undefined;
}

/** Installs the CLIs of the selected agents on a machine; their accounts are signed in under Accounts & usage. */
export const ProviderSetupFlow = React.memo(function ProviderSetupFlow(props: Readonly<{
    providerIds?: readonly AgentId[];
    machineId?: string | null;
    serverId?: string | null;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const defaultMachineId = usePrimaryMachineFromActiveSelection();
    const providerIds = React.useMemo(
        () => (props.providerIds?.length ? [...props.providerIds] : listDefaultProviderIds()),
        [props.providerIds],
    );
    const serverId = props.serverId ?? getActiveServerId();
    const machineId = props.machineId ?? defaultMachineId;
    const machine = useMachine(machineId ?? '');
    const machineLabel = machine?.metadata?.displayName ?? machine?.metadata?.host ?? machineId ?? t('machine.detectedCliUnknown');

    const [selectedProviderIds, setSelectedProviderIds] = React.useState<AgentId[]>(() => [...providerIds]);

    React.useEffect(() => {
        setSelectedProviderIds((previous) => {
            const next = providerIds.filter((providerId) => previous.includes(providerId));
            return next.length > 0 ? next : [...providerIds];
        });
    }, [providerIds]);

    const cliAvailability = useCLIDetection(machineId, {
        autoDetect: Boolean(machineId),
        agentIds: selectedProviderIds,
        serverId,
    });
    const providerDetectKeys = React.useMemo(() => {
        const out: Partial<Record<AgentId, string>> = {};
        for (const providerId of selectedProviderIds) {
            out[providerId] = getAgentCore(providerId).cli.detectKey;
        }
        return out;
    }, [selectedProviderIds]);
    const installQueue = useProviderCliInstallQueue({
        machineId,
        serverId,
        providerIds: selectedProviderIds,
        providerDetectKeys,
        installedByProviderId: cliAvailability.available,
    });
    const { hasStarted, isRunning } = installQueue.state;

    const toggleProvider = React.useCallback((providerId: AgentId) => {
        setSelectedProviderIds((previous) => {
            if (previous.includes(providerId)) {
                return previous.filter((entry) => entry !== providerId);
            }
            return [...previous, providerId];
        });
    }, []);

    const canStart = selectedProviderIds.length > 0 && Boolean(machineId) && !isRunning;
    const failedCount = selectedProviderIds.filter((providerId) => installQueue.resolveStatus(providerId).status === 'failed').length;

    return (
        <View style={{ gap: 14 }}>
            <ItemGroup
                title={t('settingsProviders.setup.title')}
                footer={t('settingsProviders.setup.footer')}
            >
                <Item
                    title={t('settingsProviders.targetMachineTitle')}
                    subtitle={machineLabel}
                    showChevron={false}
                    mode="info"
                />
                {providerIds.map((providerId) => {
                    const core = getAgentCore(providerId);
                    const selected = selectedProviderIds.includes(providerId);
                    const installStatus = installQueue.resolveStatus(providerId).status;
                    const canRetryInstall = hasStarted && !isRunning && installStatus === 'failed';
                    return (
                        <Item
                            key={providerId}
                            testID={`provider-setup-option-${providerId}`}
                            title={t(core.displayNameKey)}
                            subtitle={hasStarted ? buildInstallDetail(installStatus) : undefined}
                            selected={selected}
                            showChevron={false}
                            disabled={hasStarted && !canRetryInstall}
                            icon={<AgentIcon agentId={providerId} size={24} color={theme.colors.text.secondary} />}
                            rightElement={
                                hasStarted
                                    ? installStatus === 'installing'
                                        ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                                        : installStatus === 'installed'
                                            ? <Icon name="check-circle" size={20} color={theme.colors.accent.blue} />
                                            : installStatus === 'failed'
                                                ? <Icon name="warning-circle" size={20} color={theme.colors.text.secondary} />
                                                : installStatus === 'queued'
                                                    ? <Icon name="clock" size={20} color={theme.colors.text.secondary} />
                                                    : undefined
                                    : selected
                                        ? <Icon name="check-circle" size={20} color={theme.colors.accent.blue} />
                                        : undefined
                            }
                            onPress={async () => {
                                if (!hasStarted) {
                                    toggleProvider(providerId);
                                    return;
                                }
                                if (canRetryInstall) await installQueue.retry(providerId);
                            }}
                        />
                    );
                })}
            </ItemGroup>

            {!hasStarted ? (
                <ActionCard
                    testID="provider-setup-start-card"
                    title={t('settingsProviders.setup.startTitle')}
                    description={t('settingsProviders.setup.startDescription')}
                    disabled={!canStart}
                    primaryAction={{
                        label: t('settingsProviders.cliInstaller.confirmInstallConfirm'),
                        onPress: async () => {
                            if (!canStart) return;

                            const confirmed = await Modal.confirm(
                                t('settingsProviders.setup.confirmTitle'),
                                t('settingsProviders.setup.startDescription'),
                                {
                                    cancelText: t('common.cancel'),
                                    confirmText: t('settingsProviders.cliInstaller.confirmInstallConfirm'),
                                },
                            );
                            if (!confirmed) return;

                            await installQueue.start(selectedProviderIds);
                        },
                    }}
                />
            ) : null}

            {hasStarted && !isRunning && failedCount > 0 ? (
                <ActionCard
                    testID="provider-setup-complete-card"
                    title={t('settingsProviders.setup.failedTitle', { count: failedCount })}
                    description={t('settingsProviders.setup.failedDescription')}
                    primaryAction={{ label: t('common.done'), onPress: installQueue.reset }}
                />
            ) : null}

            {hasStarted && !isRunning && failedCount === 0 ? (
                <ActionCard
                    testID="provider-setup-complete-card"
                    title={t('settingsProviders.setup.installedTitle')}
                    description={t('settingsProviders.setup.installedDescription')}
                    primaryAction={{
                        label: t('settingsProviders.setup.signInAction'),
                        onPress: () => router.push('/settings/connected-services'),
                    }}
                    secondaryAction={{ label: t('common.done'), onPress: installQueue.reset }}
                />
            ) : null}
        </View>
    );
});
