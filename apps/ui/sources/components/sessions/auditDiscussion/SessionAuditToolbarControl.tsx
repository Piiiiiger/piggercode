import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { isSessionAuditEnabled } from '@piggercode/protocol';

import { EmbeddedTerminalToolbarIconButton } from '@/components/terminal/embedded/EmbeddedTerminalToolbarIconButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { toggleSessionAuditEnabled } from './toggleSessionAuditEnabled';
import { useSessionAuditSummary } from './useSessionAuditSummary';

export const SessionAuditToolbarControl = React.memo(function SessionAuditToolbarControl(
  props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    onOpenAuditPanel?: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const [switching, setSwitching] = React.useState(false);
  const summary = useSessionAuditSummary(props.sessionId);

  const enabled = isSessionAuditEnabled(summary?.mode);
  const pendingCount = summary?.pendingUserDecisionCount ?? 0;
  const isRunningRound = summary?.status === 'running' || summary?.status === 'awaiting_primary';

  const pillLabel = React.useMemo(() => {
    if (switching) {
      return t('auditDiscussion.toolbar.reconnecting');
    }
    if (pendingCount > 0) {
      return t('auditDiscussion.toolbar.awaitingDecision', { count: pendingCount });
    }
    if (enabled && isRunningRound) {
      return t('auditDiscussion.toolbar.discussing', {
        round: Math.max(1, summary?.round ?? 1),
        maxRounds: Math.max(2, summary?.maxRounds ?? 2),
      });
    }
    return enabled ? t('auditDiscussion.toolbar.enabled') : t('auditDiscussion.toolbar.disabled');
  }, [enabled, isRunningRound, pendingCount, summary?.maxRounds, summary?.round, switching]);

  const { onOpenAuditPanel, serverId, sessionId } = props;

  const handleTogglePress = React.useCallback(() => {
    if (switching) return;
    if (pendingCount > 0 && onOpenAuditPanel) {
      onOpenAuditPanel();
      return;
    }
    setSwitching(true);
    void toggleSessionAuditEnabled({
      sessionId,
      enabled: !enabled,
      serverId,
    }).finally(() => {
      setSwitching(false);
    });
  }, [enabled, onOpenAuditPanel, pendingCount, serverId, sessionId, switching]);

  const iconColor =
    pendingCount > 0
      ? theme.colors.state.warning.foreground
      : enabled
        ? theme.colors.accent.indigo
        : theme.colors.text.secondary;

  const pillBackground =
    pendingCount > 0
      ? theme.colors.state.warning.background
      : enabled
        ? theme.colors.surface.elevated
        : 'transparent';

  const pillBorder =
    pendingCount > 0
      ? theme.colors.state.warning.border
      : enabled
        ? theme.colors.accent.indigo
        : theme.colors.border.default;

  const textColor =
    pendingCount > 0
      ? theme.colors.state.warning.foreground
      : enabled
        ? theme.colors.text.primary
        : theme.colors.text.secondary;

  return (
    <View style={styles.row}>
      <Pressable
        testID="session-native-terminal-audit-toggle"
        accessibilityRole="button"
        accessibilityState={{ selected: enabled, busy: switching }}
        accessibilityLabel={pillLabel}
        onPress={handleTogglePress}
        style={({ pressed }) => [
          styles.toolbarPill,
          {
            backgroundColor: pillBackground,
            borderColor: pillBorder,
            opacity: pressed ? 0.72 : 1,
          },
        ]}
      >
        <View style={styles.pillInner}>
          {switching ? (
            <ActivitySpinner size="small" color={iconColor} />
          ) : (
            <Icon
              name="shield-check"
              size={14}
              weight={enabled || pendingCount > 0 ? 'fill' : 'regular'}
              color={iconColor}
            />
          )}
          <Text numberOfLines={1} style={[styles.toolbarPillText, { color: textColor }]}>
            {pillLabel}
          </Text>
        </View>
      </Pressable>
      {props.onOpenAuditPanel ? (
        <EmbeddedTerminalToolbarIconButton
          icon="sliders-horizontal"
          testID="session-native-terminal-audit-open-panel"
          accessibilityLabel={t('auditDiscussion.toolbar.openSettings')}
          onPress={props.onOpenAuditPanel}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create(() => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  toolbarPill: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 4,
    flexShrink: 1,
  },
  pillInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
  },
  toolbarPillText: {
    fontSize: 12,
    lineHeight: 16,
    flexShrink: 1,
    minWidth: 0,
    ...Typography.default('semiBold'),
  },
}));
