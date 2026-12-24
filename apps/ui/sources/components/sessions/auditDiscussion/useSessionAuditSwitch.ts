import * as React from 'react';
import { isSessionAuditEnabled } from '@piggercode/protocol';

import { t } from '@/text';

import { toggleSessionAuditEnabled } from './toggleSessionAuditEnabled';
import { useSessionAuditSummary } from './useSessionAuditSummary';

export type SessionAuditSwitch = Readonly<{
    enabled: boolean;
    switching: boolean;
    /** What a discussion of this session is at; null while none runs or waits. */
    activity: 'discussing' | 'awaitingUser' | null;
    /** The activity in words, or whether the audit is on. */
    label: string;
    toggle: () => void;
}>;

/** A session's audit discussion as its bar and menu show it: on or off, and what it is at. */
export function useSessionAuditSwitch(params: Readonly<{ sessionId: string; serverId?: string | null }>): SessionAuditSwitch {
    const { sessionId, serverId } = params;
    const summary = useSessionAuditSummary(sessionId);
    const [switching, setSwitching] = React.useState(false);

    const enabled = isSessionAuditEnabled(summary?.mode);
    const status = enabled ? summary?.status : null;
    const activity = status === 'awaiting_user'
        ? 'awaitingUser'
        : status === 'running' || status === 'awaiting_primary' ? 'discussing' : null;
    const label = switching
        ? t('auditDiscussion.toolbar.reconnecting')
        : activity === 'awaitingUser'
            ? t('auditDiscussion.toolbar.awaitingDecision', { count: Math.max(1, summary?.pendingUserDecisionCount ?? 1) })
            : activity === 'discussing'
                ? t('auditDiscussion.toolbar.discussing', {
                    round: Math.max(1, summary?.round ?? 1),
                    maxRounds: Math.max(2, summary?.maxRounds ?? 2),
                })
                : enabled ? t('auditDiscussion.toolbar.enabled') : t('auditDiscussion.toolbar.disabled');

    const toggle = React.useCallback(() => {
        if (switching) return;
        setSwitching(true);
        void toggleSessionAuditEnabled({ sessionId, enabled: !enabled, serverId }).finally(() => setSwitching(false));
    }, [enabled, serverId, sessionId, switching]);

    return { enabled, switching, activity, label, toggle };
}
