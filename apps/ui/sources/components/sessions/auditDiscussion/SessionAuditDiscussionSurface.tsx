import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  isSessionAuditEnabled,
  RPC_ERROR_CODES,
  type AuditDiscussionLedgerV1,
  type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { SessionWarningActionBanner } from '@/components/sessions/shell/SessionWarningActionBanner';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { Item } from '@/components/ui/lists/Item';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { getStorage } from '@/sync/domains/state/storage';
import {
  sessionAuditAbort,
  sessionAuditGet,
} from '@/sync/ops/sessionAuditDiscussion';
import { canUseSessionRpc } from '@/sync/ops/sessionMachineTarget';
import { useSessionServerId } from '@/sync/store/hooks';
import { t } from '@/text';
import { describeFailure } from '@/utils/errors/describeFailure';

import { SessionAuditPoints } from './SessionAuditPoints';
import { describeAuditReview } from './sessionAuditPresentation';
import { SessionAuditHeadFrame, SessionAuditReviewHead, SessionAuditStanding } from './SessionAuditReviewHead';
import { toggleSessionAuditEnabled } from './toggleSessionAuditEnabled';
import { useSessionAuditSummary } from './useSessionAuditSummary';

const LazyAuditDiscussionSettingsSection = React.lazy(async () => {
  const mod = await import('@/components/settings/auditDiscussion/AuditDiscussionSettingsSection');
  return { default: mod.AuditDiscussionSettingsSection };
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
  const contentMaxWidth = useLayoutMaxWidth();
  const [loadingInitial, setLoadingInitial] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [retryCount, setRetryCount] = React.useState(0);
  const [switchingMode, setSwitchingMode] = React.useState(false);
  const [mutating, setMutating] = React.useState(false);
  /** With the review it was meant for, since the session may be at its next one when the answer arrives. */
  const [cancelFailure, setCancelFailure] = React.useState<Readonly<{ discussionId: string; message: string }> | null>(null);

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
        setLoadError(describeFailure(t('auditDiscussion.errors.loadFailed'), res));
      })
      .catch((err) => {
        if (cancelled || readSeq !== latestReadSeqRef.current) return;
        setLoadError(describeFailure(t('auditDiscussion.errors.loadFailed'), err));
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

  const handleAbort = React.useCallback(() => {
    if (!ledger) return;
    const expectedDiscussionId = ledger.discussionId;
    setMutating(true);
    setCancelFailure(null);
    void sessionAuditAbort(
      sessionId,
      { discussionId: expectedDiscussionId },
      { serverId: effectiveServerId },
    )
      .then((res) => {
        if (!res.ok) {
          setCancelFailure({
            discussionId: expectedDiscussionId,
            message: describeFailure(t('auditDiscussion.errors.cancelFailed'), res),
          });
        } else if ('ledger' in res && res.ledger) {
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

  const sessionRunning = sessionRunToken !== null;
  const review = React.useMemo(
    () => describeAuditReview({ ledger, summary, sessionRunning }),
    [ledger, sessionRunning, summary],
  );
  const canCancel =
    sessionRunning
    && (ledger?.status === 'running' || ledger?.status === 'awaiting_primary' || ledger?.status === 'awaiting_user');
  const cancelError = canCancel && cancelFailure?.discussionId === ledger?.discussionId ? cancelFailure?.message : null;

  let content: React.ReactNode;
  if (ledger && review) {
    content = (
      <React.Fragment key={ledger.discussionId}>
        <SessionAuditReviewHead
          ledger={ledger}
          state={review}
          cancelling={mutating}
          onCancel={canCancel ? handleAbort : undefined}
        />
        <SessionAuditPoints ledger={ledger} sessionRunning={sessionRunning} />
      </React.Fragment>
    );
  } else if (loadingInitial) {
    content = (
      <View style={styles.loading}>
        <ActivitySpinner size="small" color={theme.colors.text.secondary} />
      </View>
    );
  } else if (review) {
    content = (
      <SessionAuditHeadFrame>
        <SessionAuditStanding
          state={review}
          note={sessionRunning ? null : t('auditDiscussion.standingDetail.sessionNotRunning')}
        />
      </SessionAuditHeadFrame>
    );
  } else if (!loadError) {
    content = (
      <View style={styles.empty}>
        <EmptyState
          icon={<Icon name="shield-check" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />}
          title={t(enabled ? 'auditDiscussion.empty.onTitle' : 'auditDiscussion.empty.offTitle')}
          subtitle={t(enabled ? 'auditDiscussion.empty.onBody' : 'auditDiscussion.empty.offBody')}
        />
      </View>
    );
  }

  return (
    <View style={styles.root} testID="session-audit-discussion-surface">
      <ItemList>
        {loadError ? (
          <View style={[styles.banner, { maxWidth: contentMaxWidth }]}>
            <SessionWarningActionBanner
              testID="audit-load-error-banner"
              body={loadError}
              actionLabel={t('common.retry')}
              actionTestID="audit-load-retry-button"
              onActionPress={handleRetryLoad}
            />
          </View>
        ) : null}
        {cancelError ? (
          <View style={[styles.banner, { maxWidth: contentMaxWidth }]}>
            <SessionWarningActionBanner
              testID="audit-cancel-error-banner"
              body={cancelError}
              actionLabel={t('common.retry')}
              actionTestID="audit-cancel-retry-button"
              onActionPress={handleAbort}
            />
          </View>
        ) : null}
        {content}
        <React.Suspense fallback={null}>
          <LazyAuditDiscussionSettingsSection title={t('settings.title')} popoverBoundaryRef={null}>
            <Item
              title={t('auditDiscussion.settings.sessionEnabledTitle')}
              showChevron={false}
              onPress={switchingMode ? undefined : () => handleToggleSessionAudit(!enabled)}
              rightElement={switchingMode ? (
                <ActivitySpinner size="small" color={theme.colors.text.secondary} />
              ) : (
                <Switch
                  testID="session-audit-panel-switch"
                  value={enabled}
                  onValueChange={handleToggleSessionAudit}
                />
              )}
            />
          </LazyAuditDiscussionSettingsSection>
        </React.Suspense>
      </ItemList>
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
    backgroundColor: theme.colors.background.canvas,
  },
  banner: {
    width: '100%',
    alignSelf: 'center',
    paddingTop: 16,
    paddingHorizontal: resolveItemGroupContentHorizontalInsetPx(),
  },
  loading: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  empty: {
    paddingTop: 36,
    paddingBottom: 12,
  },
}));
