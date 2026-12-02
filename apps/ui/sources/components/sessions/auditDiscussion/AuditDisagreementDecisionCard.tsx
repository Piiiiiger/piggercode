import * as React from 'react';
import { Pressable, View, useWindowDimensions } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type {
  AuditDiscussionPointV1,
  AuditReserveAuthorizationV1,
  AuditUserDecisionKind,
} from '@piggercode/protocol';

import { resolveBuiltInAgentTitle } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

export const AuditReserveGuardCard = React.memo(function AuditReserveGuardCard(
  props: Readonly<{
    reserveAuthorization: AuditReserveAuthorizationV1;
    busy: boolean;
    onDecision: (decision: 'approve_once' | 'decline') => void;
  }>,
) {
  return (
    <View style={styles.guardCard} testID="audit-reserve-guard-card">
      <Text style={styles.cardTitle}>{t('auditDiscussion.panel.reserveTitle')}</Text>
      <Text style={styles.bodyText}>
        {t('auditDiscussion.panel.reserveBody', {
          accountId: props.reserveAuthorization.accountId,
          percent: Math.round(props.reserveAuthorization.lowestRemainingPercent),
        })}
      </Text>
      <View style={styles.actionsRow}>
        <Pressable
          testID="audit-reserve-approve-once"
          disabled={props.busy}
          accessibilityRole="button"
          accessibilityLabel={t('auditDiscussion.panel.approveReserveOnceButton')}
          onPress={() => props.onDecision('approve_once')}
          style={[styles.primaryActionBtn, props.busy ? styles.disabledBtn : null]}
        >
          <Text style={styles.primaryActionText}>
            {t('auditDiscussion.panel.approveReserveOnceButton')}
          </Text>
        </Pressable>
        <Pressable
          testID="audit-reserve-decline"
          disabled={props.busy}
          accessibilityRole="button"
          accessibilityLabel={t('auditDiscussion.panel.declineReserveButton')}
          onPress={() => props.onDecision('decline')}
          style={[styles.secondaryActionBtn, props.busy ? styles.disabledBtn : null]}
        >
          <Text style={styles.secondaryActionText}>
            {t('auditDiscussion.panel.declineReserveButton')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
});

export const AuditDisagreementDecisionCard = React.memo(function AuditDisagreementDecisionCard(
  props: Readonly<{
    point: AuditDiscussionPointV1;
    busy: boolean;
    onSubmitPointDecision: (params: Readonly<{
      pointId: string;
      decision: AuditUserDecisionKind;
      customDirective?: string;
    }>) => void;
  }>,
) {
  const { width } = useWindowDimensions();
  useUnistyles();
  const useTwoColumns = width >= 640;
  const [showCustomInput, setShowCustomInput] = React.useState(false);
  const [customText, setCustomText] = React.useState('');

  const { point } = props;
  const latestPrimaryReply = point.primaryReplies[point.primaryReplies.length - 1] ?? null;
  const latestContest =
    [...point.auditorVerdicts].reverse().find((v) => v.verdict === 'contest')
    ?? point.auditorVerdicts[point.auditorVerdicts.length - 1]
    ?? null;
  const auditorTitle = resolveBuiltInAgentTitle(point.raisedByAgentId) ?? point.raisedByAgentId;

  return (
    <View style={styles.disagreementCard} testID={`audit-disagreement-card:${point.pointId}`}>
      <View style={styles.pointHeader}>
        <Text style={styles.severityPill}>{point.severity.toUpperCase()}</Text>
        <Text style={styles.cardTitle}>
          {point.pointId} · {point.title}
        </Text>
      </View>

      <View style={[styles.columnsContainer, useTwoColumns ? styles.columnsRow : styles.columnsStack]}>
        <View style={styles.stanceColumn}>
          <Text style={styles.columnLabel}>{t('auditDiscussion.panel.primaryStanceLabel')}</Text>
          {latestPrimaryReply ? (
            <>
              <Text style={styles.bodyText}>
                {latestPrimaryReply.question
                  ?? latestPrimaryReply.rationale
                  ?? latestPrimaryReply.deltaSummary
                  ?? ''}
              </Text>
              {latestPrimaryReply.evidenceRefs && latestPrimaryReply.evidenceRefs.length > 0 ? (
                <View style={styles.refsList}>
                  {latestPrimaryReply.evidenceRefs.map((ref, idx) => (
                    <Text key={`${ref.path}:${idx}`} style={styles.codeRefText}>
                      {ref.path}:{ref.lineStart}-{ref.lineEnd}
                    </Text>
                  ))}
                </View>
              ) : null}
              {latestPrimaryReply.options && latestPrimaryReply.options.length > 0 ? (
                <View style={styles.actionsRow}>
                  {latestPrimaryReply.options.map((opt, idx) => (
                    <Pressable
                      key={`${point.pointId}-opt-${idx}`}
                      testID={`audit-point-${point.pointId}-option-${idx}`}
                      disabled={props.busy}
                      accessibilityRole="button"
                      accessibilityLabel={opt}
                      onPress={() =>
                        props.onSubmitPointDecision({
                          pointId: point.pointId,
                          decision: 'custom_directive',
                          customDirective: opt,
                        })
                      }
                      style={[styles.secondaryActionBtn, props.busy ? styles.disabledBtn : null]}
                    >
                      <Text style={styles.secondaryActionText}>{opt}</Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </>
          ) : (
            <Text style={styles.bodyText}>—</Text>
          )}
        </View>

        <View style={styles.stanceColumn}>
          <Text style={styles.columnLabel}>
            {t('auditDiscussion.panel.auditorStanceLabel')} ({auditorTitle})
          </Text>
          <Text style={styles.bodyText}>{point.claim}</Text>
          {latestContest ? (
            <Text style={styles.contestSubtext}>{latestContest.rationale}</Text>
          ) : null}
          {point.evidenceRefs.length > 0 ? (
            <View style={styles.refsList}>
              {point.evidenceRefs.map((ref, idx) => (
                <Text key={`${ref.path}:${idx}`} style={styles.codeRefText}>
                  {ref.path}:{ref.lineStart}-{ref.lineEnd}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      </View>

      <View style={styles.actionsRow}>
        <Pressable
          testID={`audit-point-${point.pointId}-accept-primary`}
          disabled={props.busy}
          accessibilityRole="button"
          accessibilityLabel={t('auditDiscussion.panel.acceptPrimaryButton')}
          onPress={() =>
            props.onSubmitPointDecision({
              pointId: point.pointId,
              decision: 'accept_primary',
            })
          }
          style={[styles.secondaryActionBtn, props.busy ? styles.disabledBtn : null]}
        >
          <Text style={styles.secondaryActionText}>
            {t('auditDiscussion.panel.acceptPrimaryButton')}
          </Text>
        </Pressable>

        <Pressable
          testID={`audit-point-${point.pointId}-accept-auditor`}
          disabled={props.busy}
          accessibilityRole="button"
          accessibilityLabel={t('auditDiscussion.panel.acceptAuditorButton')}
          onPress={() =>
            props.onSubmitPointDecision({
              pointId: point.pointId,
              decision: 'accept_auditor',
            })
          }
          style={[styles.primaryActionBtn, props.busy ? styles.disabledBtn : null]}
        >
          <Text style={styles.primaryActionText}>
            {t('auditDiscussion.panel.acceptAuditorButton')}
          </Text>
        </Pressable>

        <Pressable
          testID={`audit-point-${point.pointId}-toggle-custom`}
          disabled={props.busy}
          accessibilityRole="button"
          accessibilityLabel={t('auditDiscussion.panel.customDirectiveButton')}
          onPress={() => setShowCustomInput((v) => !v)}
          style={[styles.secondaryActionBtn, props.busy ? styles.disabledBtn : null]}
        >
          <Text style={styles.secondaryActionText}>
            {t('auditDiscussion.panel.customDirectiveButton')}
          </Text>
        </Pressable>
      </View>

      {showCustomInput ? (
        <View style={styles.customDirectiveBox}>
          <TextInput
            testID={`audit-point-${point.pointId}-custom-input`}
            value={customText}
            onChangeText={setCustomText}
            placeholder={t('auditDiscussion.panel.customDirectivePlaceholder')}
            multiline
            style={styles.customInput}
          />
          <Pressable
            testID={`audit-point-${point.pointId}-submit-custom`}
            disabled={props.busy || customText.trim().length === 0}
            accessibilityRole="button"
            accessibilityLabel={t('auditDiscussion.panel.submitDecisionButton')}
            onPress={() => {
              const trimmed = customText.trim();
              if (!trimmed) return;
              props.onSubmitPointDecision({
                pointId: point.pointId,
                decision: 'custom_directive',
                customDirective: trimmed,
              });
            }}
            style={[
              styles.primaryActionBtn,
              props.busy || customText.trim().length === 0 ? styles.disabledBtn : null,
            ]}
          >
            <Text style={styles.primaryActionText}>
              {t('auditDiscussion.panel.submitDecisionButton')}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  guardCard: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.state.warning.border,
    backgroundColor: theme.colors.surface.elevated,
    gap: 10,
  },
  disagreementCard: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.elevated,
    gap: 12,
  },
  pointHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  severityPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: theme.colors.surface.inset,
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  cardTitle: {
    flex: 1,
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  columnsContainer: {
    gap: 10,
  },
  columnsRow: {
    flexDirection: 'row',
  },
  columnsStack: {
    flexDirection: 'column',
  },
  stanceColumn: {
    flex: 1,
    padding: 10,
    borderRadius: 8,
    backgroundColor: theme.colors.surface.inset,
    gap: 6,
  },
  columnLabel: {
    color: theme.colors.text.secondary,
    ...Typography.default('semiBold'),
  },
  bodyText: {
    color: theme.colors.text.primary,
    ...Typography.default(),
  },
  contestSubtext: {
    color: theme.colors.text.secondary,
    ...Typography.default(),
  },
  refsList: {
    gap: 2,
  },
  codeRefText: {
    color: theme.colors.accent.indigo,
    ...(typeof Typography.mono === 'function' ? Typography.mono() : Typography.default()),
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  primaryActionBtn: {
    minHeight: 40,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.accent.indigo,
  },
  primaryActionText: {
    color: theme.colors.surface.base,
    ...Typography.default('semiBold'),
  },
  secondaryActionBtn: {
    minHeight: 40,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.surface.base,
  },
  secondaryActionText: {
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  disabledBtn: {
    opacity: 0.5,
  },
  customDirectiveBox: {
    gap: 8,
  },
  customInput: {
    minHeight: 72,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.base,
    color: theme.colors.text.primary,
  },
}));
