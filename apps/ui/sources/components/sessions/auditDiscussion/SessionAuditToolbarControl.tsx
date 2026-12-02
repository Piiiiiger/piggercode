import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { SessionAuditMode } from '@piggercode/protocol';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { sessionAuditSetMode } from '@/sync/ops/sessionAuditDiscussion';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useSessionAuditSummary } from './useSessionAuditSummary';

const OPEN_AUDIT_PANEL_ITEM_ID = '__open_audit_panel__';

export const SessionAuditToolbarControl = React.memo(function SessionAuditToolbarControl(
  props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    onOpenAuditPanel?: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const summary = useSessionAuditSummary(props.sessionId);
  const currentMode: SessionAuditMode = summary?.mode ?? 'off';
  const pendingCount = summary?.pendingUserDecisionCount ?? 0;

  const modeLabel =
    currentMode === 'high'
      ? t('auditDiscussion.modes.high')
      : currentMode === 'standard'
        ? t('auditDiscussion.modes.standard')
        : t('auditDiscussion.modes.off');

  const items = React.useMemo(() => {
    const base = [
      {
        id: 'off',
        title: t('auditDiscussion.modes.off'),
        subtitle: t('auditDiscussion.modeDescriptions.off'),
      },
      {
        id: 'standard',
        title: t('auditDiscussion.modes.standard'),
        subtitle: t('auditDiscussion.modeDescriptions.standard'),
      },
      {
        id: 'high',
        title: t('auditDiscussion.modes.high'),
        subtitle: t('auditDiscussion.modeDescriptions.high'),
      },
    ];
    if (props.onOpenAuditPanel) {
      return [
        ...base,
        {
          id: OPEN_AUDIT_PANEL_ITEM_ID,
          title: t('auditDiscussion.panel.tabLabel'),
          subtitle:
            pendingCount > 0
              ? t('auditDiscussion.status.awaitingUserDisagreement')
              : undefined,
        },
      ];
    }
    return base;
  }, [pendingCount, props.onOpenAuditPanel]);

  const handleSelect = React.useCallback(
    (selectedId: string) => {
      setOpen(false);
      if (selectedId === OPEN_AUDIT_PANEL_ITEM_ID) {
        props.onOpenAuditPanel?.();
        return;
      }
      if (selectedId !== 'off' && selectedId !== 'standard' && selectedId !== 'high') return;
      fireAndForget(
        sessionAuditSetMode(props.sessionId, { mode: selectedId }, { serverId: props.serverId }),
        { tag: 'SessionAuditToolbarControl.setMode' },
      );
    },
    [props],
  );

  const iconColor =
    pendingCount > 0
      ? theme.colors.state.warning.foreground
      : currentMode !== 'off'
        ? theme.colors.accent.indigo
        : theme.colors.text.secondary;

  return (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      variant="selectable"
      search={false}
      selectedId={currentMode}
      showCategoryTitles={false}
      matchTriggerWidth={false}
      connectToTrigger={true}
      rowKind="item"
      itemTrigger={{
        title: `${t('auditDiscussion.title')} · ${modeLabel}`,
        icon: (
          <Icon
            name="shield-check"
            size={16}
            weight={currentMode !== 'off' || pendingCount > 0 ? 'fill' : 'regular'}
            color={iconColor}
          />
        ),
        showSelectedSubtitle: false,
        itemProps: {
          testID: 'session-native-terminal-audit-toggle',
          accessibilityLabel: `${t('auditDiscussion.title')}: ${modeLabel}`,
        },
      }}
      items={items as any}
      onSelect={handleSelect}
    />
  );
});
