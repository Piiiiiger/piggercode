import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import {
  AUDIT_AGENT_IDS,
  buildAcpConfigOptionOverridesV1,
  type AuditAgentId,
  type AuditImportanceTier,
  type AuditSlotConfigV1,
  type BackendTargetRefV1,
} from '@piggercode/protocol';

import { resolveBuiltInAgentTitle } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { useNewSessionPreflightModelsState } from '@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState';
import {
  getModelDropdownMenuItems,
  REFRESH_MODELS_DROPDOWN_ITEM_ID,
} from '@/components/settings/pickers/modelDropdownItems';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

const AUTO_MODEL_ITEM_ID = '__auto__';
const CUSTOM_MODEL_ITEM_ID = '__custom__';

const FALLBACK_EFFORT_CHOICES = [
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'xhigh', name: 'XHigh' },
] as const;

function readCurrentReasoningEffort(slot: AuditSlotConfigV1): string {
  const raw = slot.sessionConfigOptionOverrides?.overrides?.reasoning_effort?.value;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : '';
}

export const AuditSlotPresetPicker = React.memo(function AuditSlotPresetPicker(
  props: Readonly<{
    tier: AuditImportanceTier;
    slotKey: 'slot1' | 'slot2';
    title: string;
    subtitle: string;
    allowOff?: boolean;
    value: AuditSlotConfigV1;
    onChange: (next: AuditSlotConfigV1) => void;
    preflightMachineId: string | null;
    popoverBoundaryRef?: React.RefObject<any> | null;
  }>,
) {
  const { theme } = useUnistyles();
  const [openMenu, setOpenMenu] = React.useState<null | 'target' | 'model' | 'effort'>(null);

  const activeAgentId: AuditAgentId =
    props.value.targetMode === 'provider' && props.value.agentId ? props.value.agentId : 'claude';

  const backendTarget = React.useMemo<BackendTargetRefV1>(
    () => ({ kind: 'builtInAgent', agentId: activeAgentId }),
    [activeAgentId],
  );

  // Unopened pickers issue ZERO preflight model discovery RPCs (apps/ui/AGENTS.md L78)
  const preflightModels = useNewSessionPreflightModelsState({
    enabled: props.value.targetMode === 'provider' && openMenu === 'model',
    backendTarget,
    selectedMachineId: props.preflightMachineId,
    capabilityServerId: String(getActiveServerSnapshot().serverId ?? '').trim(),
  });

  const targetMenuItems = React.useMemo(() => {
    const base = [
      {
        id: 'auto',
        title: props.allowOff
          ? t('auditDiscussion.settings.slotTargetAutoSecondaryTitle')
          : t('auditDiscussion.settings.slotTargetAutoTitle'),
        subtitle: t('auditDiscussion.settings.slotTargetAutoSubtitle'),
        icon: <Icon name="sparkle" size={20} color={theme.colors.accent.indigo} />,
      },
      ...AUDIT_AGENT_IDS.map((agentId) => ({
        id: agentId,
        title: resolveBuiltInAgentTitle(agentId) ?? agentId,
        subtitle: t(`auditDiscussion.settings.providerSubtitles.${agentId}` as const),
        icon: <Icon name="robot" size={20} color={theme.colors.text.secondary} />,
      })),
    ];
    if (props.allowOff) {
      return [
        ...base,
        {
          id: 'off',
          title: t('auditDiscussion.settings.slotTargetOffTitle'),
          subtitle: t('auditDiscussion.settings.slotTargetOffSubtitle'),
          icon: <Icon name="minus-circle" size={20} color={theme.colors.text.secondary} />,
        },
      ];
    }
    return base;
  }, [props.allowOff, theme.colors.accent.indigo, theme.colors.text.secondary]);

  const selectedTargetId =
    props.value.targetMode === 'off'
      ? 'off'
      : props.value.targetMode === 'provider' && props.value.agentId
        ? props.value.agentId
        : 'auto';

  const selectedTargetLabel = React.useMemo(() => {
    if (props.value.targetMode === 'off') {
      return t('auditDiscussion.settings.slotTargetOffShort');
    }
    if (props.value.targetMode === 'provider' && props.value.agentId) {
      return resolveBuiltInAgentTitle(props.value.agentId) ?? props.value.agentId;
    }
    return t('auditDiscussion.settings.slotTargetAutoShort');
  }, [props.value.agentId, props.value.targetMode]);

  const discoveredModelItems = React.useMemo(() => {
    return getModelDropdownMenuItems({
      modelOptions: preflightModels.modelOptions,
      iconColor: theme.colors.text.secondary,
      probe: {
        phase: preflightModels.probe.phase,
        onRefresh: preflightModels.probe.onRefresh,
      },
    }).filter((item) => item.id !== 'default');
  }, [
    preflightModels.modelOptions,
    preflightModels.probe.onRefresh,
    preflightModels.probe.phase,
    theme.colors.text.secondary,
  ]);

  const modelMenuItems = React.useMemo(() => {
    return [
      {
        id: AUTO_MODEL_ITEM_ID,
        title: t('auditDiscussion.settings.autoPresetTitle'),
        subtitle: t('auditDiscussion.settings.autoPresetSubtitle'),
        icon: <Icon name="sparkle" size={20} color={theme.colors.accent.indigo} />,
      },
      ...discoveredModelItems,
      {
        id: CUSTOM_MODEL_ITEM_ID,
        title: t('auditDiscussion.settings.customModelOptionTitle'),
        subtitle: t('auditDiscussion.settings.customModelOptionSubtitle'),
        icon: <Icon name="pencil-simple" size={20} color={theme.colors.text.secondary} />,
      },
    ];
  }, [discoveredModelItems, theme.colors.accent.indigo, theme.colors.text.secondary]);

  const selectedModelItemId =
    props.value.modelMode === 'custom' && props.value.modelId ? props.value.modelId : AUTO_MODEL_ITEM_ID;

  const selectedModelDetailLabel = React.useMemo(() => {
    if (props.value.modelMode !== 'custom' || !props.value.modelId) {
      return t('auditDiscussion.settings.autoPresetTitle');
    }
    const matched = discoveredModelItems.find((item) => item.id === props.value.modelId);
    return matched?.title ?? props.value.modelId;
  }, [discoveredModelItems, props.value.modelId, props.value.modelMode]);

  const effortChoices = React.useMemo(() => {
    if (activeAgentId === 'agy') return [];
    const selectedModel = preflightModels.preflightModels?.availableModels?.find(
      (m) => m.id === props.value.modelId,
    );
    const effortOption = selectedModel?.modelOptions?.find((opt) => opt.id === 'reasoning_effort');
    if (effortOption?.options && effortOption.options.length > 0) {
      return effortOption.options;
    }
    return FALLBACK_EFFORT_CHOICES;
  }, [activeAgentId, preflightModels.preflightModels?.availableModels, props.value.modelId]);

  const effortMenuItems = React.useMemo(() => {
    return [
      {
        id: '',
        title: t('auditDiscussion.settings.effortAutoLabel'),
      },
      ...effortChoices.map((choice) => ({
        id: String(choice.value),
        title: choice.name,
      })),
    ];
  }, [effortChoices]);

  const currentEffort = readCurrentReasoningEffort(props.value);

  const handleTargetSelect = React.useCallback(
    (selectedId: string) => {
      setOpenMenu(null);
      if (selectedId === 'off' && props.allowOff) {
        props.onChange({ targetMode: 'off', modelMode: 'auto' });
        return;
      }
      if (selectedId === 'auto') {
        props.onChange({ targetMode: 'auto', modelMode: 'auto' });
        return;
      }
      if (selectedId === 'claude' || selectedId === 'codex' || selectedId === 'agy') {
        if (props.value.targetMode === 'provider' && props.value.agentId === selectedId) {
          return;
        }
        props.onChange({
          targetMode: 'provider',
          agentId: selectedId,
          modelMode: 'auto',
        });
      }
    },
    [props],
  );

  const handleModelSelect = React.useCallback(
    (selectedId: string) => {
      if (props.value.targetMode !== 'provider' || !props.value.agentId) {
        setOpenMenu(null);
        return;
      }
      const agentId = props.value.agentId;
      if (selectedId === REFRESH_MODELS_DROPDOWN_ITEM_ID) {
        preflightModels.probe.onRefresh?.();
        return;
      }
      if (selectedId === AUTO_MODEL_ITEM_ID) {
        props.onChange({
          targetMode: 'provider',
          agentId,
          modelMode: 'auto',
          ...(agentId !== 'agy' && props.value.sessionConfigOptionOverrides
            ? { sessionConfigOptionOverrides: props.value.sessionConfigOptionOverrides }
            : {}),
        });
        setOpenMenu(null);
        return;
      }
      if (selectedId === CUSTOM_MODEL_ITEM_ID) {
        setOpenMenu(null);
        fireAndForget(
          (async () => {
            const entered = await Modal.prompt(
              t('auditDiscussion.settings.customModelPromptTitle'),
              t('auditDiscussion.settings.customModelPromptDescription'),
              { defaultValue: props.value.modelId ?? '' },
            );
            const trimmed = typeof entered === 'string' ? entered.trim() : '';
            if (!trimmed) return;
            props.onChange({
              targetMode: 'provider',
              agentId,
              modelMode: 'custom',
              modelId: trimmed,
              ...(agentId !== 'agy' && props.value.sessionConfigOptionOverrides
                ? { sessionConfigOptionOverrides: props.value.sessionConfigOptionOverrides }
                : {}),
            });
          })(),
          { tag: 'AuditSlotPresetPicker.promptCustomModel' },
        );
        return;
      }

      const trimmedModel = String(selectedId ?? '').trim();
      if (!trimmedModel) return;
      props.onChange({
        targetMode: 'provider',
        agentId,
        modelMode: 'custom',
        modelId: trimmedModel,
        ...(agentId !== 'agy' && props.value.sessionConfigOptionOverrides
          ? { sessionConfigOptionOverrides: props.value.sessionConfigOptionOverrides }
          : {}),
      });
      setOpenMenu(null);
    },
    [preflightModels.probe, props],
  );

  const handleEffortSelect = React.useCallback(
    (selectedId: string) => {
      if (
        props.value.targetMode !== 'provider'
        || !props.value.agentId
        || props.value.agentId === 'agy'
      ) {
        setOpenMenu(null);
        return;
      }
      const isCustom = props.value.modelMode === 'custom' && Boolean(props.value.modelId);
      const baseSlot: AuditSlotConfigV1 = isCustom
        ? {
            targetMode: 'provider',
            agentId: props.value.agentId,
            modelMode: 'custom',
            modelId: props.value.modelId,
          }
        : {
            targetMode: 'provider',
            agentId: props.value.agentId,
            modelMode: 'auto',
          };
      const nextEffort = String(selectedId ?? '').trim();
      if (!nextEffort) {
        props.onChange(baseSlot);
        setOpenMenu(null);
        return;
      }
      const now = Date.now();
      props.onChange({
        ...baseSlot,
        sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
          updatedAt: now,
          overrides: {
            reasoning_effort: {
              updatedAt: now,
              value: nextEffort,
            },
          },
        }),
      });
      setOpenMenu(null);
    },
    [props],
  );

  const showModelPicker = props.value.targetMode === 'provider' && Boolean(props.value.agentId);
  const showEffortPicker = showModelPicker && props.value.agentId !== 'agy';

  const providerTitle =
    props.value.agentId ? resolveBuiltInAgentTitle(props.value.agentId) ?? props.value.agentId : '';

  return (
    <>
      <DropdownMenu
        open={openMenu === 'target'}
        onOpenChange={(next) => setOpenMenu(next ? 'target' : null)}
        variant="selectable"
        search={false}
        selectedId={selectedTargetId}
        showCategoryTitles={false}
        matchTriggerWidth={true}
        connectToTrigger={true}
        rowKind="item"
        popoverBoundaryRef={props.popoverBoundaryRef}
        itemTrigger={{
          title: props.title,
          subtitle: props.subtitle,
          showSelectedSubtitle: false,
          detailFormatter: () => selectedTargetLabel,
          itemProps: {
            testID: `audit-slot-${props.tier}-${props.slotKey}-target-trigger`,
          },
        }}
        items={targetMenuItems as any}
        onSelect={handleTargetSelect}
      />
      {showModelPicker ? (
        <DropdownMenu
          open={openMenu === 'model'}
          onOpenChange={(next) => setOpenMenu(next ? 'model' : null)}
          variant="selectable"
          search={true}
          searchPlaceholder={t('auditDiscussion.settings.searchModelsPlaceholder')}
          selectedId={selectedModelItemId}
          showCategoryTitles={false}
          matchTriggerWidth={true}
          connectToTrigger={true}
          rowKind="item"
          popoverBoundaryRef={props.popoverBoundaryRef}
          itemTrigger={{
            title: t('auditDiscussion.settings.modelTitle', { provider: providerTitle }),
            subtitle: t('auditDiscussion.settings.modelSubtitle'),
            showSelectedSubtitle: false,
            detailFormatter: () => selectedModelDetailLabel,
            itemProps: {
              testID: `audit-slot-${props.tier}-${props.slotKey}-model-trigger`,
            },
          }}
          items={modelMenuItems as any}
          onSelect={handleModelSelect}
        />
      ) : null}
      {showEffortPicker ? (
        <DropdownMenu
          open={openMenu === 'effort'}
          onOpenChange={(next) => setOpenMenu(next ? 'effort' : null)}
          variant="selectable"
          search={false}
          selectedId={currentEffort}
          showCategoryTitles={false}
          matchTriggerWidth={true}
          connectToTrigger={true}
          rowKind="item"
          popoverBoundaryRef={props.popoverBoundaryRef}
          itemTrigger={{
            title: t('auditDiscussion.settings.effortTitle', { provider: providerTitle }),
            subtitle: t('auditDiscussion.settings.effortSubtitle'),
            showSelectedSubtitle: false,
            detailFormatter: () =>
              effortChoices.find((c) => c.value === currentEffort)?.name
              ?? (currentEffort || t('auditDiscussion.settings.effortAutoLabel')),
            itemProps: {
              testID: `audit-slot-${props.tier}-${props.slotKey}-effort-trigger`,
            },
          }}
          items={effortMenuItems as any}
          onSelect={handleEffortSelect}
        />
      ) : null}
    </>
  );
});
