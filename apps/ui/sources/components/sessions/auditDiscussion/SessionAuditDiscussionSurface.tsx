import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import * as Clipboard from 'expo-clipboard';
import {
  isSessionAuditEnabled,
  RPC_ERROR_CODES,
  type AuditBadgeCode,
  type AuditDiscussionLedgerV1,
  type AuditDiscussionPointV1,
  type AuditParticipantRecordV1,
  type AuditUserDecisionKind,
  type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { resolveBuiltInAgentTitle } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Switch } from '@/components/ui/forms/Switch';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { getStorage } from '@/sync/domains/state/storage';
import {
  sessionAuditAbort,
  sessionAuditDecide,
  sessionAuditGet,
} from '@/sync/ops/sessionAuditDiscussion';
import { canUseSessionRpc } from '@/sync/ops/sessionMachineTarget';
import { useSessionServerId } from '@/sync/store/hooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
  AuditDisagreementDecisionCard,
  AuditReserveGuardCard,
} from './AuditDisagreementDecisionCard';
import { toggleSessionAuditEnabled } from './toggleSessionAuditEnabled';
import { useSessionAuditSummary } from './useSessionAuditSummary';

const LazyAuditDiscussionSettingsSection = React.lazy(async () => {
  const mod = await import('@/components/settings/auditDiscussion/AuditDiscussionSettingsSection');
  return { default: mod.AuditDiscussionSettingsSection };
});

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

function translatePointStatus(status: AuditDiscussionPointV1['status']): string {
  switch (status) {
    case 'resolved':
      return t('auditDiscussion.pointStatus.resolved');
    case 'user_decided':
      return t('auditDiscussion.pointStatus.userDecided');
    case 'disputed':
      return t('auditDiscussion.pointStatus.disputed');
    default:
      return t('auditDiscussion.pointStatus.open');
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
        {point.pointId} · {point.title} · {translatePointStatus(point.status)}
      </Text>
      <Text style={styles.resolvedPointClaim}>{point.claim}</Text>
    </View>
  );
});

type CommitReadLedgerInput = Readonly<{
  targetActivationId: number;
  fetchedSummaryDiscussionId: string | null;
  runToken: string | null;
  nextLedger: AuditDiscussionLedgerV1 | null;
}>;

type CommitMutationLedgerFn = (
  targetActivationId: number,
  expectedDiscussionId: string,
  nextLedger: AuditDiscussionLedgerV1,
) => void;

type CommitReadLedgerFn = (input: CommitReadLedgerInput) => 'accepted' | 'lagging_mismatch';

const ActiveAuditSurfaceBody = React.memo(function ActiveAuditSurfaceBody(
  props: Readonly<{
    activationId: number;
    sessionId: string;
    effectiveServerId?: string;
    sessionRunToken: string | null;
    summary: SessionAuditDiscussionSummaryV1 | null;
    retainedLedger: AuditDiscussionLedgerV1 | null;
    visibleLedger: AuditDiscussionLedgerV1 | null;
    emptyDiscoveryLoaded: boolean;
    commitReadLedger: CommitReadLedgerFn;
    commitMutationLedger: CommitMutationLedgerFn;
  }>,
) {
  const { theme } = useUnistyles();
  const boundaryRef = React.useRef<View | null>(null);
  const [loadingInitial, setLoadingInitial] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [retryCount, setRetryCount] = React.useState(0);
  const [switchingMode, setSwitchingMode] = React.useState(false);
  const [mutating, setMutating] = React.useState(false);
  const [copiedPrompt, setCopiedPrompt] = React.useState(false);

  const latestReadSeqRef = React.useRef(0);
  const retainedLedgerRef = React.useRef<AuditDiscussionLedgerV1 | null>(props.retainedLedger);
  React.useLayoutEffect(() => {
    retainedLedgerRef.current = props.retainedLedger;
  }, [props.retainedLedger]);

  const {
    activationId,
    commitMutationLedger,
    commitReadLedger,
    effectiveServerId,
    emptyDiscoveryLoaded,
    sessionId,
    sessionRunToken,
    summary,
    visibleLedger: ledger,
  } = props;
  const enabled = isSessionAuditEnabled(summary?.mode);
  const summaryDiscussionId = summary?.discussionId ?? null;
  const summaryLedgerRevision = summary?.ledgerRevision ?? 0;

  React.useEffect(() => {
    const currentLedger = retainedLedgerRef.current;
    if (summaryDiscussionId) {
      if (
        currentLedger
        && currentLedger.discussionId === summaryDiscussionId
        && currentLedger.revision >= summaryLedgerRevision
      ) {
        setLoadError(null);
        return;
      }
    } else if (!currentLedger && emptyDiscoveryLoaded) {
      return;
    }

    if (sessionRunToken === null || !canUseSessionRpc(sessionId)) {
      return;
    }

    let cancelled = false;
    const readSeq = ++latestReadSeqRef.current;
    setLoadError(null);
    if (!currentLedger || (summaryDiscussionId && currentLedger.discussionId !== summaryDiscussionId)) {
      setLoadingInitial(true);
    }

    void sessionAuditGet(sessionId, {}, { serverId: effectiveServerId })
      .then((res) => {
        if (cancelled || readSeq !== latestReadSeqRef.current) return;
        if (res.ok) {
          const outcome = commitReadLedger({
            targetActivationId: activationId,
            fetchedSummaryDiscussionId: summaryDiscussionId,
            runToken: sessionRunToken,
            nextLedger: res.ledger,
          });
          if (outcome === 'lagging_mismatch') {
            setLoadError(t('common.unavailable'));
          } else {
            setLoadError(null);
          }
          return;
        }
        if (res.errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
          commitReadLedger({
            targetActivationId: activationId,
            fetchedSummaryDiscussionId: summaryDiscussionId,
            runToken: sessionRunToken,
            nextLedger: null,
          });
          setLoadError(null);
          return;
        }
        setLoadError(res.error || t('common.unavailable'));
      })
      .catch((err) => {
        if (cancelled || readSeq !== latestReadSeqRef.current) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled && readSeq === latestReadSeqRef.current) {
          setLoadingInitial(false);
        }
      });

    return () => {
      cancelled = true;
      setLoadingInitial(false);
    };
  }, [
    activationId,
    commitReadLedger,
    effectiveServerId,
    emptyDiscoveryLoaded,
    retryCount,
    sessionId,
    sessionRunToken,
    summaryDiscussionId,
    summaryLedgerRevision,
  ]);

  const handleRetryLoad = React.useCallback(() => {
    setRetryCount((c) => c + 1);
  }, []);

  const handleToggleSessionAudit = React.useCallback(
    (nextEnabled: boolean) => {
      if (switchingMode || nextEnabled === enabled) return;
      setSwitchingMode(true);
      void toggleSessionAuditEnabled({
        sessionId,
        enabled: nextEnabled,
        serverId: effectiveServerId,
      }).finally(() => {
        setSwitchingMode(false);
      });
    },
    [effectiveServerId, enabled, sessionId, switchingMode],
  );

  const handlePointDecision = React.useCallback(
    (params: Readonly<{
      pointId: string;
      decision: AuditUserDecisionKind;
      customDirective?: string;
    }>) => {
      if (!ledger) return;
      const expectedDiscussionId = ledger.discussionId;
      const decisionId = `ui-dec:${expectedDiscussionId}:r${ledger.revision}:${params.pointId}:${params.decision}`;
      setMutating(true);
      void sessionAuditDecide(
        sessionId,
        {
          discussionId: expectedDiscussionId,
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
        { serverId: effectiveServerId },
      )
        .then((res) => {
          if (res.ok && 'ledger' in res && res.ledger) {
            setLoadError(null);
            commitMutationLedger(
              activationId,
              expectedDiscussionId,
              res.ledger as AuditDiscussionLedgerV1,
            );
          }
        })
        .finally(() => {
          setMutating(false);
        });
    },
    [activationId, commitMutationLedger, effectiveServerId, ledger, sessionId],
  );

  const handleReserveDecision = React.useCallback(
    (reserveDecision: 'approve_once' | 'decline') => {
      if (!ledger) return;
      const expectedDiscussionId = ledger.discussionId;
      const decisionId = `ui-res:${expectedDiscussionId}:r${ledger.revision}:${reserveDecision}`;
      setMutating(true);
      void sessionAuditDecide(
        sessionId,
        {
          discussionId: expectedDiscussionId,
          decisionId,
          expectedRevision: ledger.revision,
          reserveDecision,
        },
        { serverId: effectiveServerId },
      )
        .then((res) => {
          if (res.ok && 'ledger' in res && res.ledger) {
            setLoadError(null);
            commitMutationLedger(
              activationId,
              expectedDiscussionId,
              res.ledger as AuditDiscussionLedgerV1,
            );
          }
        })
        .finally(() => {
          setMutating(false);
        });
    },
    [activationId, commitMutationLedger, effectiveServerId, ledger, sessionId],
  );

  const handleAbort = React.useCallback(() => {
    if (!ledger) return;
    const expectedDiscussionId = ledger.discussionId;
    setMutating(true);
    void sessionAuditAbort(
      sessionId,
      { discussionId: expectedDiscussionId },
      { serverId: effectiveServerId },
    )
      .then((res) => {
        if (res.ok && 'ledger' in res && res.ledger) {
          setLoadError(null);
          commitMutationLedger(
            activationId,
            expectedDiscussionId,
            res.ledger as AuditDiscussionLedgerV1,
          );
        }
      })
      .finally(() => {
        setMutating(false);
      });
  }, [activationId, commitMutationLedger, effectiveServerId, ledger, sessionId]);

  const handleCopyContinuePrompt = React.useCallback(() => {
    fireAndForget(
      Clipboard.setStringAsync(t('auditDiscussion.panel.continuePromptText')).then(() => {
        setCopiedPrompt(true);
      }),
      { tag: 'SessionAuditDiscussionSurface.copyContinuePrompt' },
    );
  }, []);

  const statusText = React.useMemo(() => {
    if (switchingMode) {
      return t('auditDiscussion.toolbar.reconnecting');
    }
    const status = ledger?.status ?? summary?.status ?? null;
    const round = ledger?.round ?? summary?.round ?? 1;
    const maxRounds = ledger?.maxRounds ?? summary?.maxRounds ?? 2;
    if (!status) {
      return enabled ? t('auditDiscussion.status.idle') : t('auditDiscussion.status.disabled');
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
  }, [
    enabled,
    ledger?.pendingUserAction?.reason,
    ledger?.round,
    ledger?.maxRounds,
    ledger?.status,
    summary?.maxRounds,
    summary?.pendingUserReason,
    summary?.round,
    summary?.status,
    switchingMode,
  ]);

  const openDisputedPoints = React.useMemo(() => {
    if (!ledger || ledger.status !== 'awaiting_user' || ledger.pendingUserAction?.reason !== 'disagreement') {
      return [];
    }
    const targetIds = new Set(ledger.pendingUserAction.openPointIds);
    return ledger.points.filter(
      (p) => targetIds.has(p.pointId) && (p.status === 'open' || p.status === 'disputed'),
    );
  }, [ledger]);

  const otherPoints = React.useMemo(() => {
    if (!ledger) return [];
    const disputedSet = new Set(openDisputedPoints.map((p) => p.pointId));
    return ledger.points.filter((p) => !disputedSet.has(p.pointId));
  }, [ledger, openDisputedPoints]);

  const hasUnackedDirective =
    (ledger && ledger.directiveRevision !== null && ledger.ackedDirectiveRevision !== ledger.directiveRevision)
    || Boolean(summary?.hasUnackedDirective);

  const recognizedTierLabel =
    ledger?.tier === 'high'
      ? t('auditDiscussion.panel.recognizedHighTier')
      : t('auditDiscussion.panel.recognizedStandardTier');

  return (
    <View ref={boundaryRef} style={styles.root} testID="session-audit-discussion-surface">
      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* 1. Simple Session ON / OFF Switch Card */}
        <View style={styles.toggleCard}>
          <View style={styles.toggleHeaderRow}>
            <View style={styles.toggleTitleCol}>
              <Text style={styles.toggleCardTitle}>{t('auditDiscussion.panel.sessionSwitchTitle')}</Text>
              <Text style={styles.statusBannerText}>{statusText}</Text>
            </View>
            {switchingMode ? (
              <ActivitySpinner size="small" color={theme.colors.accent.indigo} />
            ) : (
              <Switch
                testID="session-audit-panel-switch"
                value={enabled}
                onValueChange={handleToggleSessionAudit}
              />
            )}
          </View>
          {ledger && (ledger.status === 'running' || ledger.status === 'awaiting_primary') ? (
            <Pressable
              testID="audit-abort-button"
              disabled={mutating}
              onPress={handleAbort}
              style={styles.abortBtn}
            >
              <Text style={styles.abortBtnText}>{t('auditDiscussion.panel.abortButton')}</Text>
            </Pressable>
          ) : null}
        </View>

        {/* 2. Safe Continuation Banner when human ruling is ready */}
        {hasUnackedDirective ? (
          <View style={styles.directiveBanner} testID="audit-directive-ready-banner">
            <Text style={styles.directiveBannerText}>
              {t('auditDiscussion.panel.directiveReadyBanner')}
            </Text>
            <Pressable
              testID="audit-copy-continue-prompt"
              onPress={handleCopyContinuePrompt}
              style={styles.copyBtn}
            >
              <Text style={styles.copyBtnText}>
                {copiedPrompt
                  ? t('auditDiscussion.panel.copiedContinuePrompt')
                  : t('auditDiscussion.panel.copyContinuePromptButton')}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {loadError ? (
          <View style={styles.errorBanner} testID="audit-load-error-banner">
            <Text style={styles.errorBannerText}>{loadError}</Text>
            <Pressable
              testID="audit-load-retry-button"
              accessibilityRole="button"
              accessibilityLabel={t('common.retry')}
              onPress={handleRetryLoad}
              style={styles.retryBtn}
            >
              <Text style={styles.retryBtnText}>{t('common.retry')}</Text>
            </Pressable>
          </View>
        ) : null}

        {/* 3. Active / Latest Discussion Record (shown only when a discussion exists) */}
        {loadingInitial && !ledger ? (
          <View style={styles.centeredBox}>
            <ActivitySpinner size="small" color={theme.colors.text.secondary} />
          </View>
        ) : ledger ? (
          <View style={styles.sectionBlock}>
            <View style={styles.sectionCard}>
              <View style={styles.goalHeaderRow}>
                <Text style={styles.sectionLabel}>{t('auditDiscussion.panel.goalLabel')}</Text>
                <View style={styles.tierBadge}>
                  <Text style={styles.tierBadgeText}>{recognizedTierLabel}</Text>
                </View>
              </View>
              <Text style={styles.goalText}>{ledger.brief.goal}</Text>
            </View>

            {ledger.participants.length > 0 ? (
              <View style={styles.sectionCard}>
                <Text style={styles.sectionLabel}>{t('auditDiscussion.panel.participantsLabel')}</Text>
                {ledger.participants.map((participant) => (
                  <AuditParticipantRow key={participant.slotId} participant={participant} />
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

            {openDisputedPoints.map((point) => (
              <AuditDisagreementDecisionCard
                key={point.pointId}
                point={point}
                busy={mutating}
                onSubmitPointDecision={handlePointDecision}
              />
            ))}

            {otherPoints.length > 0 ? (
              <View style={styles.sectionCard}>
                <Text style={styles.sectionLabel}>{t('auditDiscussion.panel.pointsLabel')}</Text>
                {otherPoints.map((point) => (
                  <AuditResolvedPointRow key={point.pointId} point={point} />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {/* 4. Inline Auditor Model & Thinking Effort Settings */}
        <View style={styles.settingsWrapper}>
          <React.Suspense fallback={null}>
            <LazyAuditDiscussionSettingsSection popoverBoundaryRef={boundaryRef} />
          </React.Suspense>
        </View>
      </ScrollView>
    </View>
  );
});

type ScopedAuditCacheState = Readonly<{
  scopeKey: string;
  activationId: number;
  ledger: AuditDiscussionLedgerV1 | null;
  observedSummaryDiscussionId: string | null;
  emptyDiscoveryRunToken: string | null;
}>;

export const SessionAuditDiscussionSurface = React.memo(function SessionAuditDiscussionSurface(
  props: Readonly<{
    sessionId: string;
    scopeId?: string;
    serverId?: string | null;
    isActive?: boolean;
  }>,
) {
  const isActive = props.isActive !== false;
  const summary = useSessionAuditSummary(props.sessionId);
  const sessionServerId = useSessionServerId(props.sessionId);
  const activeServer = useActiveServerSnapshot();

  const explicitServerId =
    typeof props.serverId === 'string' && props.serverId.trim().length > 0
      ? props.serverId.trim()
      : null;
  const fallbackServerId =
    typeof activeServer.serverId === 'string' && activeServer.serverId.trim().length > 0
      ? activeServer.serverId.trim()
      : null;
  const effectiveServerId = explicitServerId ?? sessionServerId ?? fallbackServerId ?? undefined;
  const scopeKey = `${effectiveServerId ?? ''}:${props.sessionId}`;

  const sessionRunToken = getStorage()((storeState) => {
    const sess = storeState.sessions[props.sessionId];
    if (!sess || sess.active !== true) return null;
    return `${sess.activeAt ?? 0}:${sess.resumingAt ?? 0}`;
  });

  // Preserve last-known-good ledger across tab switches on the same scope while isolating
  // (effectiveServerId, sessionId) activations (including A -> B -> A) in committed React state.
  const [scopedCache, setScopedCache] = React.useState<ScopedAuditCacheState>(() => ({
    scopeKey,
    activationId: 1,
    ledger: null,
    observedSummaryDiscussionId: null,
    emptyDiscoveryRunToken: null,
  }));

  if (scopedCache.scopeKey !== scopeKey) {
    setScopedCache({
      scopeKey,
      activationId: scopedCache.activationId + 1,
      ledger: null,
      observedSummaryDiscussionId: null,
      emptyDiscoveryRunToken: null,
    });
  }

  const activeCache: ScopedAuditCacheState =
    scopedCache.scopeKey === scopeKey
      ? scopedCache
      : {
          scopeKey,
          activationId: scopedCache.activationId + 1,
          ledger: null,
          observedSummaryDiscussionId: null,
          emptyDiscoveryRunToken: null,
        };

  const committedSummaryDiscussionIdRef = React.useRef<string | null>(summary?.discussionId ?? null);
  const committedActivationIdRef = React.useRef<number>(activeCache.activationId);
  React.useLayoutEffect(() => {
    committedSummaryDiscussionIdRef.current = summary?.discussionId ?? null;
    committedActivationIdRef.current = activeCache.activationId;
  }, [activeCache.activationId, summary?.discussionId]);

  const commitReadLedger = React.useCallback<CommitReadLedgerFn>((input) => {
    if (input.targetActivationId !== committedActivationIdRef.current) {
      return 'accepted';
    }
    const liveSummaryDiscussionId = committedSummaryDiscussionIdRef.current;
    if (
      liveSummaryDiscussionId !== null
      && (input.nextLedger === null || input.nextLedger.discussionId !== liveSummaryDiscussionId)
    ) {
      return 'lagging_mismatch';
    }

    setScopedCache((prev) => {
      if (prev.activationId !== input.targetActivationId) return prev;
      if (input.nextLedger === null) {
        return {
          ...prev,
          ledger: null,
          observedSummaryDiscussionId: null,
          emptyDiscoveryRunToken: input.runToken,
        };
      }
      if (
        prev.ledger
        && prev.ledger.discussionId === input.nextLedger.discussionId
        && prev.ledger.revision > input.nextLedger.revision
      ) {
        return prev;
      }
      return {
        ...prev,
        ledger: input.nextLedger,
        observedSummaryDiscussionId: input.fetchedSummaryDiscussionId,
        emptyDiscoveryRunToken: null,
      };
    });
    return 'accepted';
  }, []);

  const commitMutationLedger = React.useCallback<CommitMutationLedgerFn>(
    (targetActivationId, expectedDiscussionId, nextLedger) => {
      if (targetActivationId !== committedActivationIdRef.current) return;
      const liveSummaryDiscussionId = committedSummaryDiscussionIdRef.current;
      if (liveSummaryDiscussionId !== null && liveSummaryDiscussionId !== expectedDiscussionId) {
        return;
      }
      setScopedCache((prev) => {
        if (prev.activationId !== targetActivationId) return prev;
        if (!prev.ledger || prev.ledger.discussionId !== expectedDiscussionId) return prev;
        if (nextLedger.discussionId !== expectedDiscussionId) return prev;
        if (nextLedger.revision < prev.ledger.revision) return prev;
        return {
          ...prev,
          ledger: nextLedger,
        };
      });
    },
    [],
  );

  if (!isActive) {
    return <View style={styles.root} testID="session-audit-discussion-surface-inactive" />;
  }

  const visibleLedger =
    summary?.discussionId
    && activeCache.ledger
    && activeCache.ledger.discussionId !== summary.discussionId
    && summary.discussionId !== activeCache.observedSummaryDiscussionId
      ? null
      : activeCache.ledger;

  const emptyDiscoveryLoaded =
    sessionRunToken !== null && activeCache.emptyDiscoveryRunToken === sessionRunToken;

  return (
    <ActiveAuditSurfaceBody
      key={activeCache.activationId}
      activationId={activeCache.activationId}
      sessionId={props.sessionId}
      effectiveServerId={effectiveServerId}
      sessionRunToken={sessionRunToken}
      summary={summary}
      retainedLedger={activeCache.ledger}
      visibleLedger={visibleLedger}
      emptyDiscoveryLoaded={emptyDiscoveryLoaded}
      commitReadLedger={commitReadLedger}
      commitMutationLedger={commitMutationLedger}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    backgroundColor: theme.colors.surface.base,
  },
  scrollContent: {
    padding: 12,
    gap: 12,
    paddingBottom: 28,
  },
  toggleCard: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.elevated,
    gap: 10,
  },
  toggleHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  toggleTitleCol: {
    flex: 1,
    gap: 4,
  },
  toggleCardTitle: {
    fontSize: 15,
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  statusBannerText: {
    fontSize: 13,
    lineHeight: 18,
    color: theme.colors.text.secondary,
    ...Typography.default(),
  },
  abortBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: theme.colors.state.danger.background,
  },
  abortBtnText: {
    fontSize: 12,
    color: theme.colors.state.danger.foreground,
    ...Typography.default('semiBold'),
  },
  directiveBanner: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.accent.indigo,
    backgroundColor: theme.colors.surface.elevated,
    gap: 8,
  },
  directiveBannerText: {
    fontSize: 13,
    color: theme.colors.text.primary,
    ...Typography.default(),
  },
  copyBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: theme.colors.accent.indigo,
  },
  copyBtnText: {
    fontSize: 12,
    color: theme.colors.surface.base,
    ...Typography.default('semiBold'),
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.state.danger.border,
    backgroundColor: theme.colors.surface.elevated,
    gap: 10,
  },
  errorBannerText: {
    flex: 1,
    fontSize: 13,
    color: theme.colors.state.danger.foreground,
    ...Typography.default(),
  },
  retryBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.base,
  },
  retryBtnText: {
    fontSize: 12,
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  centeredBox: {
    paddingVertical: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionBlock: {
    gap: 10,
  },
  sectionCard: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.elevated,
    gap: 8,
  },
  goalHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tierBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: theme.colors.surface.inset,
  },
  tierBadgeText: {
    fontSize: 11,
    color: theme.colors.accent.indigo,
    ...Typography.default('semiBold'),
  },
  sectionLabel: {
    fontSize: 12,
    color: theme.colors.text.secondary,
    ...Typography.default('semiBold'),
  },
  goalText: {
    fontSize: 13,
    color: theme.colors.text.primary,
    ...Typography.default(),
  },
  participantRow: {
    gap: 4,
    paddingVertical: 4,
  },
  participantTitle: {
    fontSize: 13,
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
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: theme.colors.surface.inset,
  },
  badgeText: {
    fontSize: 11,
    color: theme.colors.text.secondary,
    ...Typography.default(),
  },
  resolvedPointRow: {
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border.subtle,
    gap: 4,
  },
  resolvedPointHeader: {
    fontSize: 12,
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  resolvedPointClaim: {
    fontSize: 12,
    color: theme.colors.text.secondary,
    ...Typography.default(),
  },
  settingsWrapper: {
    marginHorizontal: -4,
  },
}));
