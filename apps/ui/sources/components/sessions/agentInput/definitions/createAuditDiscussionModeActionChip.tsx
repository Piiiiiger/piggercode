import * as React from 'react';
import { Pressable, View } from 'react-native';
import type { SessionAuditMode } from '@piggercode/protocol';

import { AgentInputSelectionListPopover } from '@/components/sessions/agentInput/components/AgentInputSelectionListPopover';
import type {
  AgentInputExtraActionChip,
  AgentInputExtraActionChipRenderContext,
} from '@/components/sessions/agentInput/agentInputContracts';
import { Icon } from '@/components/ui/icons/Icon';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import type { SelectionListStep } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import {
  AGENT_INPUT_CHIP_ICON_SIZE_PX,
  AGENT_INPUT_CHIP_ICON_STYLE,
  AGENT_INPUT_MENU_ICON_SIZE_PX,
} from './agentInputChipIconMetrics';

function formatAuditModeLabel(mode: SessionAuditMode): string {
  switch (mode) {
    case 'high':
      return t('auditDiscussion.modes.high');
    case 'standard':
      return t('auditDiscussion.modes.standard');
    default:
      return t('auditDiscussion.modes.off');
  }
}

export function buildAuditDiscussionModeRootStep(params: Readonly<{
  onSelect?: (next: SessionAuditMode) => void;
}>): SelectionListStep {
  const options: ReadonlyArray<{ id: SessionAuditMode; label: string; subtitle: string }> = [
    {
      id: 'off',
      label: t('auditDiscussion.modes.off'),
      subtitle: t('auditDiscussion.modeDescriptions.off'),
    },
    {
      id: 'standard',
      label: t('auditDiscussion.modes.standard'),
      subtitle: t('auditDiscussion.modeDescriptions.standard'),
    },
    {
      id: 'high',
      label: t('auditDiscussion.modes.high'),
      subtitle: t('auditDiscussion.modeDescriptions.high'),
    },
  ];

  return {
    id: 'audit-discussion-mode-root',
    title: t('auditDiscussion.title'),
    sections: [
      {
        kind: 'static',
        id: 'audit-discussion-mode',
        options: options.map((option) => ({
          id: option.id,
          label: option.label,
          subtitle: option.subtitle,
          onSelect: params.onSelect ? () => params.onSelect!(option.id) : undefined,
        })),
      },
    ],
  };
}

const AuditDiscussionModeChip = React.memo(function AuditDiscussionModeChip(
  props: Readonly<{
    mode: SessionAuditMode;
    onModeChange: (next: SessionAuditMode) => void;
    ctx: AgentInputExtraActionChipRenderContext;
  }>,
) {
  const [open, setOpen] = React.useState(false);
  const anchorRef = React.useRef<React.ElementRef<typeof View> | null>(null);
  const rootStep = React.useMemo(
    () => buildAuditDiscussionModeRootStep({ onSelect: props.onModeChange }),
    [props.onModeChange],
  );
  const modeLabel = formatAuditModeLabel(props.mode);

  return (
    <>
      <View ref={anchorRef} collapsable={false} style={{ alignSelf: 'flex-start' }}>
        <Pressable
          testID="agent-input-audit-discussion-mode-chip"
          onPress={() => setOpen((current) => !current)}
          hitSlop={{ top: 5, bottom: 10, left: 0, right: 0 }}
          style={({ pressed }) => props.ctx.chipStyle(Boolean(pressed))}
          accessibilityRole="button"
          accessibilityLabel={`${t('auditDiscussion.title')}: ${modeLabel}`}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon
              name="shield-check"
              size={AGENT_INPUT_CHIP_ICON_SIZE_PX}
              weight={props.mode !== 'off' ? 'fill' : 'regular'}
              color={props.ctx.iconColor}
              style={AGENT_INPUT_CHIP_ICON_STYLE}
            />
            {props.ctx.showLabel ? (
              <Text numberOfLines={1} style={props.ctx.textStyle}>
                {props.mode === 'off' ? t('auditDiscussion.title') : `${t('auditDiscussion.title')}: ${modeLabel}`}
              </Text>
            ) : null}
          </View>
        </Pressable>
      </View>

      <AgentInputSelectionListPopover
        open={open}
        anchorRef={anchorRef}
        rootStep={rootStep}
        selectedOptionId={props.mode}
        onSelect={() => undefined}
        onRequestClose={() => setOpen(false)}
        maxHeightCap={320}
      />
    </>
  );
});

export function createAuditDiscussionModeActionChip(params: Readonly<{
  mode: SessionAuditMode;
  onModeChange: (next: SessionAuditMode) => void;
}>): AgentInputExtraActionChip {
  const modeLabel = formatAuditModeLabel(params.mode);
  return {
    key: 'new-session-audit-discussion-mode',
    controlId: 'auditDiscussionMode',
    stabilityKey: `audit:${params.mode}`,
    collapsedOptionsPopover: {
      presentation: 'list',
      title: t('auditDiscussion.title'),
      label: `${t('auditDiscussion.title')}: ${modeLabel}`,
      icon: (tint) =>
        normalizeNodeForView(
          <Icon
            name="shield-check"
            size={AGENT_INPUT_MENU_ICON_SIZE_PX}
            weight={params.mode !== 'off' ? 'fill' : 'regular'}
            color={tint}
          />,
        ),
      rootStep: buildAuditDiscussionModeRootStep({ onSelect: params.onModeChange }),
      selectedOptionId: params.mode,
      onSelect: () => undefined,
      maxHeightCap: 320,
    },
    render: (ctx) => (
      <AuditDiscussionModeChip
        mode={params.mode}
        onModeChange={params.onModeChange}
        ctx={ctx}
      />
    ),
  };
}
