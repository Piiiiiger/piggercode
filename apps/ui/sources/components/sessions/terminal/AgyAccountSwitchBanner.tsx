import * as React from 'react';
import { View } from 'react-native';

import { AGY_DEFAULT_ACCOUNT_ID } from '@piggercode/protocol';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { embeddedTerminalPaneStyles } from '@/components/terminal/embedded/embeddedTerminalPaneStyles';
import { useCachedMachineAgyAccounts } from '@/hooks/server/connectedServices/useMachineAgyAccounts';
import {
    agyAccountLabel,
    resolveAgyAccountRemark,
} from '@/sync/domains/connectedServices/agyAccountLabel';
import {
    AGY_SWITCHED_BANNER_VISIBLE_MS,
    readAgyAccountId,
    readAgyAccountSwitch,
    type AgyAccountSwitchStateV1,
} from '@/sync/domains/connectedServices/agyAccountSwitch';
import {
    readTerminalAccountSwitch,
    resolveTerminalConnectedProfileLabel,
    type TerminalAccountSwitchStateV1,
} from '@/sync/domains/connectedServices/terminalAccountSwitch';
import { storage } from '@/sync/domains/state/storageStore';
import { confirmAgyAccountSwitch } from '@/sync/ops/agyAccountSwitch';
import { readDisplayMachineTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { confirmTerminalAccountSwitch } from '@/sync/ops/terminalAccountSwitch';
import { t } from '@/text';

/** setTimeout's longest delay (32-bit signed milliseconds); a longer one fires at once. */
const MAX_TIMEOUT_MS = 2_147_483_647;

type AnySwitchState = AgyAccountSwitchStateV1 | TerminalAccountSwitchStateV1;

function formatLocalTime(ms: number): string {
    const date = new Date(ms);
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function waitingDetail(waitingFor: TerminalAccountSwitchStateV1['waitingFor'] | AgyAccountSwitchStateV1['waitingFor']): string | null {
    switch (waitingFor) {
        case 'idle': return t('terminalEmbedded.agyAccount.waitingFor.idle');
        case 'input': return t('terminalEmbedded.agyAccount.waitingFor.input');
        case 'draft': return t('terminalEmbedded.agyAccount.waitingFor.draft');
        case 'conversation': return t('terminalEmbedded.agyAccount.waitingFor.conversation');
        case 'unknown_input': return t('terminalEmbedded.agyAccount.waitingFor.unknownInput');
        case 'limit_dialog': return t('terminalEmbedded.agyAccount.waitingFor.limitDialog');
        default: return null;
    }
}

function stateMessage(
    state: AnySwitchState,
    formatName: (id: string | undefined) => string,
): string | null {
    switch (state.state) {
        case 'waiting': {
            const to = formatName(state.toAccountId);
            const base = state.reason === 'manual'
                ? t('terminalEmbedded.agyAccount.waitingManual', { to })
                : state.reason === 'priority'
                    ? t('terminalEmbedded.agyAccount.waitingPriority', { to })
                    : state.reason === 'low'
                        ? t('terminalEmbedded.agyAccount.waitingLow', { to })
                        : state.reason === 'removed'
                            ? t('terminalEmbedded.agyAccount.waitingRemoved', { to })
                            : t('terminalEmbedded.agyAccount.waitingExhausted', { to });
            const detail = waitingDetail(state.waitingFor);
            return detail ? `${base} ${detail}` : base;
        }
        case 'needs_confirmation':
            return state.reason === 'manual'
                ? t('terminalEmbedded.agyAccount.needsConfirmationManual')
                : state.reason === 'priority'
                    ? t('terminalEmbedded.agyAccount.needsConfirmationPriority')
                    : state.reason === 'low'
                        ? t('terminalEmbedded.agyAccount.needsConfirmationLow')
                        : state.reason === 'removed'
                            ? t('terminalEmbedded.agyAccount.needsConfirmationRemoved')
                            : t('terminalEmbedded.agyAccount.needsConfirmationExhausted');
        case 'switched':
            return t('terminalEmbedded.agyAccount.switched', {
                from: formatName(state.fromAccountId),
                to: formatName(state.toAccountId),
            });
        case 'all_exhausted':
            return typeof state.earliestResetAtMs === 'number'
                ? t('terminalEmbedded.agyAccount.allExhaustedAt', { time: formatLocalTime(state.earliestResetAtMs) })
                : t('terminalEmbedded.agyAccount.allExhausted');
        case 'failed':
            return state.failure === 'target_start_failed'
                ? t('terminalEmbedded.agyAccount.failedTarget', {
                    to: formatName(state.toAccountId),
                    from: formatName(state.fromAccountId),
                })
                : state.failure === 'no_usable_account'
                    ? t('terminalEmbedded.agyAccount.failedNoUsableAccount')
                    : t('terminalEmbedded.agyAccount.failedSource');
        case 'none':
            return null;
    }
}

type ConfirmFailure = 'unsupported' | 'failed' | null;

/**
 * The account switch banner above a native-terminal session (`agyAccountSwitchV1` for Gemini or
 * `terminalAccountSwitchV1` for Codex/Claude) and the confirmation button for D9 background subprocesses.
 */
export const AgyAccountSwitchBanner = React.memo(function AgyAccountSwitchBanner(props: Readonly<{
    sessionId: string;
    testIdPrefix?: string | null;
}>) {
    const styles = embeddedTerminalPaneStyles;
    const metadata = storage((s) => s.sessions[props.sessionId]?.metadata ?? null);
    const connectedServicesV2 = storage((s) => s.profile?.connectedServicesV2 ?? null);
    const labelsByKey = storage((s) => s.settings?.connectedServicesProfileLabelByKey ?? null);

    const agyState = React.useMemo(() => readAgyAccountSwitch(metadata), [metadata]);
    const terminalState = React.useMemo(() => readTerminalAccountSwitch(metadata), [metadata]);
    const accountId = React.useMemo(() => readAgyAccountId(metadata), [metadata]);

    const activeSource: 'agy' | 'terminal' | null = React.useMemo(() => {
        if (terminalState && agyState) {
            if (terminalState.state !== 'none' && agyState.state === 'none') return 'terminal';
            if (agyState.state !== 'none' && terminalState.state === 'none') return 'agy';
            return terminalState.updatedAtMs >= agyState.updatedAtMs ? 'terminal' : 'agy';
        }
        if (terminalState) return 'terminal';
        if (agyState) return 'agy';
        return null;
    }, [agyState, terminalState]);

    const state: AnySwitchState | null = activeSource === 'terminal'
        ? terminalState
        : activeSource === 'agy'
            ? agyState
            : null;

    const agyMachineId = React.useMemo(() => {
        if (activeSource !== 'agy' || !metadata) return null;
        const displayMachineId = readDisplayMachineTargetForSession({
            sessionId: props.sessionId,
            metadata,
        })?.machineId;
        if (typeof displayMachineId === 'string' && displayMachineId.trim()) {
            return displayMachineId.trim();
        }
        const rawMachineId = (metadata as { machineId?: unknown }).machineId;
        return typeof rawMachineId === 'string' && rawMachineId.trim() ? rawMachineId.trim() : null;
    }, [activeSource, metadata, props.sessionId]);
    const cachedAgyAccounts = useCachedMachineAgyAccounts(agyMachineId);

    const formatName = React.useCallback((id: string | undefined): string => {
        if (!id) return t('terminalEmbedded.agyAccount.otherAccount');
        if (activeSource === 'terminal') {
            if (id === 'native') return t('sessionInfo.accountNative');
            return resolveTerminalConnectedProfileLabel({
                connectedServicesV2,
                labelsByKey,
                serviceId: terminalState?.serviceId ?? null,
                profileId: id,
            });
        }
        const match = cachedAgyAccounts.find((account) => account.accountId === id);
        const remark = resolveAgyAccountRemark({
            labelsByKey,
            machineId: agyMachineId,
            accountId: id,
            accountEntry: match?.accountEntry,
        });
        return agyAccountLabel({
            accountId: id,
            email: match?.email,
            label: remark,
        });
    }, [activeSource, agyMachineId, cachedAgyAccounts, connectedServicesV2, labelsByKey, terminalState?.serviceId]);

    const requestId = state?.requestId ?? null;
    const [pendingRequestId, setPendingRequestId] = React.useState<string | null>(null);
    const [confirmFailure, setConfirmFailure] = React.useState<{ requestId: string | null; kind: ConfirmFailure }>({
        requestId: null,
        kind: null,
    });

    // `switched` is a short notice: hide it once its minute is up.
    const [, forceRender] = React.useReducer((n: number) => n + 1, 0);
    // `all_exhausted` is stale once its reset time has passed: a machine with one login never reads again to clear it.
    const hideAtMs = state?.state === 'switched'
        ? state.updatedAtMs + AGY_SWITCHED_BANNER_VISIBLE_MS
        : state?.state === 'all_exhausted' && typeof state.earliestResetAtMs === 'number'
            ? state.earliestResetAtMs
            : null;
    React.useEffect(() => {
        if (hideAtMs === null) return;
        const remaining = hideAtMs - Date.now();
        if (remaining <= 0) return;
        // Capped: a longer delay would fire at once (only a malformed reset time weeks away gets here).
        const timer = setTimeout(forceRender, Math.min(remaining, MAX_TIMEOUT_MS));
        return () => clearTimeout(timer);
    }, [hideAtMs]);

    const onConfirm = React.useCallback(() => {
        if (!requestId || !activeSource) return;
        setPendingRequestId(requestId);
        // A new try starts clean: an earlier failure's note does not stay beside it.
        setConfirmFailure({ requestId: null, kind: null });
        const confirmOp = activeSource === 'terminal'
            ? confirmTerminalAccountSwitch({ sessionId: props.sessionId, requestId })
            : confirmAgyAccountSwitch({ sessionId: props.sessionId, requestId });
        void confirmOp.then((result) => {
            if (result === 'unsupported' || result === 'failed') {
                setConfirmFailure({ requestId, kind: result });
                // A refusal that can be retried frees the button; an old CLI never will accept it.
                if (result === 'failed') setPendingRequestId((current) => (current === requestId ? null : current));
            }
            // `done`: the button stays down until the runner moves the state on. `stale`: the state is already moving on.
            // Neither leaves a failure note behind.
        });
    }, [activeSource, props.sessionId, requestId]);

    if (!state) return null;

    const expired = hideAtMs !== null && Date.now() >= hideAtMs;
    const message = expired ? null : stateMessage(state, formatName);
    const showSudoNote = activeSource === 'agy'
        && agyState?.sudoUnavailable === true
        && accountId !== AGY_DEFAULT_ACCOUNT_ID;
    if (!message && !showSudoNote) return null;

    const testId = (suffix: string) => (props.testIdPrefix ? `${props.testIdPrefix}-${suffix}` : undefined);
    const failure = confirmFailure.requestId === requestId ? confirmFailure.kind : null;
    const showConfirm = state.state === 'needs_confirmation' && requestId !== null && failure !== 'unsupported';
    const failureMessage = failure === 'unsupported'
        ? t('terminalEmbedded.agyAccount.needsUpdate')
        : failure === 'failed'
            ? t('terminalEmbedded.agyAccount.confirmFailed')
            : null;

    return (
        <View testID={testId('agy-account-banner')} style={{ flexDirection: 'column' }} accessibilityLiveRegion="polite">
            {message ? (
                <View style={styles.banner}>
                    <Text testID={testId('agy-account-message')} style={styles.bannerUrl}>
                        {failureMessage ? `${message} ${failureMessage}` : message}
                    </Text>
                    {showConfirm ? (
                        <RoundButton
                            testID={testId('agy-account-confirm')}
                            size="small"
                            title={t('terminalEmbedded.agyAccount.confirm')}
                            disabled={pendingRequestId === requestId}
                            loading={pendingRequestId === requestId}
                            onPress={onConfirm}
                        />
                    ) : null}
                </View>
            ) : null}
            {showSudoNote ? (
                <View style={styles.banner}>
                    <Text testID={testId('agy-account-sudo')} style={styles.bannerUrl}>
                        {t('terminalEmbedded.agyAccount.sudoUnavailable')}
                    </Text>
                </View>
            ) : null}
        </View>
    );
});
