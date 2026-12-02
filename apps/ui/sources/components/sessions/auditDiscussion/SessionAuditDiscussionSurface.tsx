import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import * as Clipboard from 'expo-clipboard';
import type {
  AuditBadgeCode,
  AuditDiscussionLedgerV1,
  AuditDiscussionPointV1,
  AuditParticipantRecordV1,
  AuditUserDecisionKind,
  SessionAuditMode,
} from '@piggercode/protocol';

import { resolveBuiltInAgentTitle } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import {
  sessionAuditAbort,
  sessionAuditDecide,
  sessionAuditGet,
  sessionAuditSetMode,
} from '@/sync/ops/sessionAuditDiscussion';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
  AuditDisagreementDecisionCard,
  AuditReserveGuardCard,
} from './AuditDisagreementDecisionCard';
import { useSessionAuditSummary } from './useSessionAuditSummary';

const MODES: readonly SessionAuditMode[] = ['off', 'standard', 'high'];

function translateAuditBadge(code: AuditBadgeCode): string {
  switch (code) {
    case 'same_provider_adversarial':
      return t('auditDiscussion.badges.sameProviderAdversarial');
    case 'preset_fallback_to_auto':
      return t('auditDiscussion.badges.presetFallbackToAuto');
    case 'cross_provider_fallback':
      return t('auditDiscussion.badges.crossProviderFallback');
    case 'quota_unknown':
      return t('auditDiscussion.badges.quotaUnknown');
  }
}

const AuditParticipantRow = React.memo(function AuditParticipantRow(
  props: Readonly<{ participant: AuditParticipantRecordV1 }>,
) {
  const { participant } = props;
  const title = resolveBuiltInAgentTitle(participant.effectiveAgentId) ?? participant.effectiveAgentId;
  return (
    <View style={styles.participantRow}>
      <Text style={styles.participantTitle}>
        {title}
        {participant.effectiveModelId ? ` · ${participant.effectiveModelId}` : ''}
        {participant.effectiveReasoningEffort ? ` (${participant.effectiveReasoningEffort})` : ''}
      </Text>
      {participant.badges.length > 0 ? (
        <View style={styles.badgesRow}>
          {participant.badges.map((badge) => (
            <View key={badge} style={styles.badgeChip} testID={`audit-badge:${badge}`}>
              <Text style={styles.badgeText}>{translateAuditBadge(badge)}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
});

const AuditResolvedPointRow = React.memo(function AuditResolvedPointRow(
  props: Readonly<{ point: AuditDiscussionPointV1 }>,
) {
  const { point } = props;
  return (
    <View style={styles.resolvedPointRow} testID={`audit-point-row:${point.pointId}`}>
      <Text style={styles.resolvedPointHeader}>
        {point.pointId} · [{point.severity}] {point.title} ({point.status})
      </Text>
      <Text style={styles.resolvedPointClaim}>{point.claim}</Text>
    </View>
  );
});

export const SessionAuditDiscussionSurface = React.memo(function SessionAuditDiscussionSurface(
  props: Readonly<{
    sessionId: string;
    scopeId?: string;
    serverId?: string | null;
    isActive?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const isActive = props.isActive !== false;
  const summary = useSessionAuditSummary(props.sessionId);

  // Preserve last-known-good ledger across refreshes (apps/ui/AGENTS.md L72)
  const [ledger, setLedger] = React.useState<AuditDiscussionLedgerV1 | null>(null);
  const [loadingInitial, setLoadingInitial] = React.useState(false);
  const [mutating, setMutating] = React.useState(false);
  const [copiedPrompt, setCopiedPrompt] = React.useState(false);

  const inFlightKeyRef = React.useRef<string | null>(null);
  const lastLoadedKeyRef = React.useRef<string | null>(null);

  const currentMode: SessionAuditMode = summary?.mode ?? 'off';
  const targetFetchKey = `${props.sessionId}:${summary?.discussionId ?? 'none'}:${summary?.ledgerRevision ?? 0}`;

  React.useEffect(() => {
    if (!isActive) return;
    if (lastLoadedKeyRef.current === targetFetchKey || inFlightKeyRef.current === targetFetchKey) {
      return;
    }

    let cancelled = false;
    inFlightKeyRef.current = targetFetchKey;
    if (!ledger) setLoadingInitial(true);

    void sessionAuditGet(props.sessionId, {}, { serverId: props.serverId })
      .then((res) => {
        if (cancelled) return;
        if (res.ok) {
          lastLoadedKeyRef.current = targetFetchKey;
          setLedger(res.ledger);
        }
      })
      .finally(() => {
        if (inFlightKeyRef.current === targetFetchKey) {
          inFlightKeyRef.current = null;
        }
        if (!cancelled) {
          setLoadingInitial(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isActive, ledger, props.serverId, props.sessionId, targetFetchKey]);

  const handleSelectMode = React.useCallback(
    (mode: SessionAuditMode) => {
      if (mode === currentMode) return;
      fireAndForget(
        sessionAuditSetMode(props.sessionId, { mode }, { serverId: props.serverId }),
        { tag: 'SessionAuditDiscussionSurface.setMode' },
      );
    },
    [currentMode, props.serverId, props.sessionId],
  );

  const handlePointDecision = React.useCallback(
    (params: Readonly<{
      pointId: string;
      decision: AuditUserDecisionKind;
      customDirective?: string;
    }>) => {
      if (!ledger) return;
      // Deterministic idempotency key per (discussionId, revision, pointId, decision) so double-clicks never conflict!
      const decisionId = `ui-dec:${ledger.discussionId}:r${ledger.revision}:${params.pointId}:${params.decision}`;
      setMutating(true);
      void sessionAuditDecide(
        props.sessionId,
        {
          discussionId: ledger.discussionId,
          decisionId,
          expectedRevision: ledger.revision,
          decisions: [
            {
              pointId: params.pointId,
              decision: params.decision,
              ...(params.customDirective ? { customDirective: params.customDirective } : {}),
            },
          ],
        },
        { serverId: props.serverId },
      )
        .then((res) => {
          if (res.ok && 'ledger' in res && res.ledger) {
            setLedger(res.ledger as AuditDiscussionLedgerV1);
          }
        })
        .finally(() => {
          setMutating(false);
        });
    },
    [ledger, props.serverId, props.sessionId],
  );

  const handleReserveDecision = React.useCallback(
    (reserveDecision: 'approve_once' | 'decline') => {
      if (!ledger) return;
      const decisionId = `ui-res:${ledger.discussionId}:r${ledger.revision}:${reserveDecision}`;
      setMutating(true);
      void sessionAuditDecide(
        props.sessionId,
        {
          discussionId: ledger.discussionId,
          decisionId,
          expectedRevision: ledger.revision,
          reserveDecision,
        },
        { serverId: props.serverId },
      )
        .then((res) => {
          if (res.ok && 'ledger' in res && res.ledger) {
            setLedger(res.ledger as AuditDiscussionLedgerV1);
          }
        })
        .finally(() => {
          setMutating(false);
        });
    },
    [ledger, props.serverId, props.sessionId],
  );

  const handleAbort = React.useCallback(() => {
    if (!ledger) return;
    setMutating(true);
    void sessionAuditAbort(
      props.sessionId,
      { discussionId: ledger.discussionId },
      { serverId: props.serverId },
    )
      .then((res) => {
        if (res.ok && 'ledger' in res && res.ledger) {
          setLedger(res.ledger as AuditDiscussionLedgerV1);
        }
      })
      .finally(() => {
        setMutating(false);
      });
  }, [ledger, props.serverId, props.sessionId]);

  const handleCopyContinuePrompt = React.useCallback(() => {
    fireAndForget(
      Clipboard.setStringAsync(t('auditDiscussion.panel.continuePromptText')).then(() => {
        setCopiedPrompt(true);
      }),
      { tag: 'SessionAuditDiscussionSurface.copyContinuePrompt' },
    );
  }, []);

  const statusText = React.useMemo(() => {
    const status = ledger?.status ?? summary?.status ?? null;
    const round = ledger?.round ?? summary?.round ?? 1;
    const maxRounds = ledger?.maxRounds ?? summary?.maxRounds ?? 2;
    if (!status) {
      return currentMode === 'off'
        ? t('auditDiscussion.status.disabled')
        : t('auditDiscussion.status.idle');
    }
    switch (status) {
      case 'running':
        return t('auditDiscussion.status.running', { round, maxRounds });
      case 'awaiting_primary':
        return t('auditDiscussion.status.awaitingPrimary', { round, maxRounds });
      case 'awaiting_user':
        return (ledger?.pendingUserAction?.reason ?? summary?.pendingUserReason) === 'reserve_guard'
          ? t('auditDiscussion.status.awaitingUserReserve')
          : t('auditDiscussion.status.awaitingUserDisagreement');
      case 'converged':
        return t('auditDiscussion.status.converged');
      case 'incomplete':
        return t('auditDiscussion.status.incomplete');
      case 'aborted':
        return t('auditDiscussion.status.aborted');
    }
  }, [currentMode, ledger, summary]);

  const openDecisionPoints = React.useMemo(() => {
    if (!ledger || ledger.status !== 'awaiting_user' || ledger.pendingUserAction?.reason !== 'disagreement') {
      return [];
    }
    const openIdSet = new Set(ledger.pendingUserAction.openPointIds);
    return ledger.points.filter((p) => openIdSet.has(p.pointId));
  }, [ledger]);

  const otherPoints = React.useMemo(() => {
    if (!ledger) return [];
    const openIdSet = new Set(openDecisionPoints.map((p) => p.pointId));
    return ledger.points.filter((p) => !openIdSet.has(p.pointId));
  }, [ledger, openDecisionPoints]);

  const hasUnackedDirective =
    summary?.hasUnackedDirective === true
    || (ledger !== null
      && ledger.directiveRevision !== null
      && ledger.ackedDirectiveRevision !== ledger.directiveRevision);

  const canAbort =
    ledger !== null
    && (ledger.status === 'running' || ledger.status === 'awaiting_primary' || ledger.status === 'awaiting_user');

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      testID="session-audit-discussion-surface"
    >
      <View style={styles.modeSegmentRow}>
        {MODES.map((mode) => {
          const selected = currentMode === mode;
          const label =
            mode === 'high'
              ? t('auditDiscussion.modes.high')
              : mode === 'standard'
                ? t('auditDiscussion.modes.standard')
                : t('auditDiscussion.modes.off');
          return (
            <Pressable
              key={mode}
              testID={`audit-surface-mode:${mode}`}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={label}
              onPress={() => handleSelectMode(mode)}
              style={[styles.modePill, selected ? styles.modePillSelected : null]}
            >
              <Text style={selected ? styles.modePillTextSelected : styles.modePillText}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.statusBanner}>
        {ledger?.status === 'running' || loadingInitial ? (
          <ActivitySpinner size="small" color={theme.colors.accent.indigo} />
        ) : null}
        <Text style={styles.statusText}>{statusText}</Text>
        {canAbort ? (
          <Pressable
            testID="audit-abort-button"
            disabled={mutating}
            accessibilityRole="button"
            accessibilityLabel={t('auditDiscussion.panel.abortButton')}
            onPress={handleAbort}
            style={styles.abortBtn}
          >
            <Text style={styles.abortBtnText}>{t('auditDiscussion.panel.abortButton')}</Text>
          </Pressable>
        ) : null}
      </View>

      {hasUnackedDirective ? (
        <View style={styles.directiveReadyCard} testID="audit-directive-ready-banner">
          <Text style={styles.directiveReadyText}>
            {t('auditDiscussion.panel.directiveReadyBanner')}
          </Text>
          <Pressable
            testID="audit-copy-continue-prompt"
            accessibilityRole="button"
            accessibilityLabel={t('auditDiscussion.panel.copyContinuePromptButton')}
            onPress={handleCopyContinuePrompt}
            style={styles.copyPromptBtn}
          >
            <Text style={styles.copyPromptBtnText}>
              {copiedPrompt
                ? t('auditDiscussion.panel.copiedContinuePrompt')
                : t('auditDiscussion.panel.copyContinuePromptButton')}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {!ledger && !loadingInitial ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyTitle}>{t('auditDiscussion.panel.emptyTitle')}</Text>
          <Text style={styles.emptySubtitle}>{t('auditDiscussion.panel.emptySubtitle')}</Text>
        </View>
      ) : null}

      {ledger ? (
        <>
          <View style={styles.sectionBox}>
            <Text style={styles.sectionHeading}>{t('auditDiscussion.panel.goalLabel')}</Text>
            <Text style={styles.goalText}>{ledger.brief.goal}</Text>
          </View>

          {ledger.participants.length > 0 ? (
            <View style={styles.sectionBox}>
              <Text style={styles.sectionHeading}>{t('auditDiscussion.panel.participantsLabel')}</Text>
              {ledger.participants.map((p) => (
                <AuditParticipantRow key={p.slotId} participant={p} />
              ))}
            </View>
          ) : null}

          {ledger.status === 'awaiting_user'
          && ledger.pendingUserAction?.reason === 'reserve_guard'
          && ledger.pendingUserAction.reserveAuthorization ? (
            <AuditReserveGuardCard
              reserveAuthorization={ledger.pendingUserAction.reserveAuthorization}
              busy={mutating}
              onDecision={handleReserveDecision}
            />
          ) : null}

          {openDecisionPoints.map((point) => (
            <AuditDisagreementDecisionCard
              key={point.pointId}
              point={point}
              busy={mutating}
              onSubmitPointDecision={handlePointDecision}
            />
          ))}

          {otherPoints.length > 0 ? (
            <View style={styles.sectionBox}>
              <Text style={styles.sectionHeading}>{t('auditDiscussion.panel.pointsLabel')}</Text>
              {otherPoints.map((point) => (
                <AuditResolvedPointRow key={point.pointId} point={point} />
              ))}
            </View>
          ) : null}
        </>
      ) : null}
    </ScrollView>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface.base,
  },
  content: {
    padding: 14,
    gap: 14,
  },
  modeSegmentRow: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 10,
    backgroundColor: theme.colors.surface.inset,
    gap: 4,
  },
  modePill: {
    flex: 1,
    minHeight: 36,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modePillSelected: {
    backgroundColor: theme.colors.surface.elevated,
  },
  modePillText: {
    color: theme.colors.text.secondary,
    ...Typography.default(),
  },
  modePillTextSelected: {
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 10,
    backgroundColor: theme.colors.surface.inset,
    gap: 10,
  },
  statusText: {
    flex: 1,
    color: theme.colors.text.primary,
    ...Typography.default(),
  },
  abortBtn: {
    minHeight: 34,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  abortBtnText: {
    color: theme.colors.state.danger.foreground,
    ...Typography.default('semiBold'),
  },
  directiveReadyCard: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.accent.indigo,
    backgroundColor: theme.colors.surface.elevated,
    gap: 10,
  },
  directiveReadyText: {
    color: theme.colors.text.primary,
    ...Typography.default(),
  },
  copyPromptBtn: {
    alignSelf: 'flex-start',
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: theme.colors.accent.indigo,
    alignItems: 'center',
    justifyContent: 'center',
  },
  copyPromptBtnText: {
    color: theme.colors.surface.base,
    ...Typography.default('semiBold'),
  },
  emptyBox: {
    paddingVertical: 28,
    paddingHorizontal: 12,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: {
    color: theme.colors.text.primary,
    textAlign: 'center',
    ...Typography.default('semiBold'),
  },
  emptySubtitle: {
    color: theme.colors.text.secondary,
    textAlign: 'center',
    ...Typography.default(),
  },
  sectionBox: {
    padding: 12,
    borderRadius: 10,
    backgroundColor: theme.colors.surface.inset,
    gap: 8,
  },
  sectionHeading: {
    color: theme.colors.text.secondary,
    ...Typography.default('semiBold'),
  },
  goalText: {
    color: theme.colors.text.primary,
    ...Typography.default(),
  },
  participantRow: {
    gap: 6,
  },
  participantTitle: {
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  badgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  badgeChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: theme.colors.surface.elevated,
  },
  badgeText: {
    color: theme.colors.accent.indigo,
    ...Typography.default('semiBold'),
  },
  resolvedPointRow: {
    paddingVertical: 6,
    gap: 4,
  },
  resolvedPointHeader: {
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  resolvedPointClaim: {
    color: theme.colors.text.secondary,
    ...Typography.default(),
  },
}));
