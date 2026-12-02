import * as React from 'react';
import { Pressable, View } from 'react-native';
import { isSessionAuditEnabled, type SessionAuditMode } from '@piggercode/protocol';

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

export function buildAuditDiscussionModeRootStep(params: Readonly<{
  onSelect?: (next: SessionAuditMode) => void;
}>): SelectionListStep {
  return {
    id: 'audit-discussion-mode-root',
    title: t('auditDiscussion.title'),
    sections: [
      {
        kind: 'static',
        id: 'audit-discussion-mode',
        options: [
          {
            id: 'off',
            label: t('auditDiscussion.modes.off'),
            subtitle: t('auditDiscussion.modeDescriptions.off'),
            onSelect: params.onSelect ? () => params.onSelect!('off') : undefined,
          },
          {
            id: 'on',
            label: t('auditDiscussion.modes.on'),
            subtitle: t('auditDiscussion.modeDescriptions.on'),
            onSelect: params.onSelect ? () => params.onSelect!('on') : undefined,
          },
        ],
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
  const enabled = isSessionAuditEnabled(props.mode);
  const label = enabled ? t('auditDiscussion.toolbar.enabled') : t('auditDiscussion.title');

  return (
    <View style={{ alignSelf: 'flex-start' }}>
      <Pressable
        testID="agent-input-audit-discussion-mode-chip"
        onPress={() => props.onModeChange(enabled ? 'off' : 'on')}
        hitSlop={{ top: 5, bottom: 10, left: 0, right: 0 }}
        style={({ pressed }) => props.ctx.chipStyle(Boolean(pressed))}
        accessibilityRole="button"
        accessibilityState={{ selected: enabled }}
        accessibilityLabel={label}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon
            name="shield-check"
            size={AGENT_INPUT_CHIP_ICON_SIZE_PX}
            weight={enabled ? 'fill' : 'regular'}
            color={props.ctx.iconColor}
            style={AGENT_INPUT_CHIP_ICON_STYLE}
          />
          {props.ctx.showLabel ? (
            <Text numberOfLines={1} style={props.ctx.textStyle}>
              {label}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </View>
  );
});

export function createAuditDiscussionModeActionChip(params: Readonly<{
  mode: SessionAuditMode;
  onModeChange: (next: SessionAuditMode) => void;
}>): AgentInputExtraActionChip {
  const enabled = isSessionAuditEnabled(params.mode);
  const normalizedSelectedId: 'on' | 'off' = enabled ? 'on' : 'off';
  const label = enabled ? t('auditDiscussion.toolbar.enabled') : t('auditDiscussion.toolbar.disabled');
  return {
    key: 'new-session-audit-discussion-mode',
    controlId: 'auditDiscussionMode',
    stabilityKey: `audit:${normalizedSelectedId}`,
    collapsedOptionsPopover: {
      presentation: 'list',
      title: t('auditDiscussion.title'),
      label,
      icon: (tint) =>
        normalizeNodeForView(
          <Icon
            name="shield-check"
            size={AGENT_INPUT_MENU_ICON_SIZE_PX}
            weight={enabled ? 'fill' : 'regular'}
            color={tint}
          />,
        ),
      rootStep: buildAuditDiscussionModeRootStep({ onSelect: params.onModeChange }),
      selectedOptionId: normalizedSelectedId,
      onSelect: () => undefined,
      maxHeightCap: 260,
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
