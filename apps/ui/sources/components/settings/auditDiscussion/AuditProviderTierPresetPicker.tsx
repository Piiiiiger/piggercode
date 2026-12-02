import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import {
  buildAcpConfigOptionOverridesV1,
  type AuditAgentId,
  type AuditImportanceTier,
  type AuditProviderPresetV1,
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

const AUTO_PRESET_ITEM_ID = '__auto__';
const CUSTOM_MODEL_ITEM_ID = '__custom__';

const FALLBACK_EFFORT_CHOICES = [
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'xhigh', name: 'XHigh' },
] as const;

function readCurrentReasoningEffort(preset: AuditProviderPresetV1): string {
  const raw = preset.sessionConfigOptionOverrides?.overrides?.reasoning_effort?.value;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : '';
}

export const AuditProviderTierPresetPicker = React.memo(function AuditProviderTierPresetPicker(
  props: Readonly<{
    agentId: AuditAgentId;
    tier: AuditImportanceTier;
    value: AuditProviderPresetV1;
    onChange: (next: AuditProviderPresetV1) => void;
    preflightMachineId: string | null;
    popoverBoundaryRef?: React.RefObject<any> | null;
  }>,
) {
  const { theme } = useUnistyles();
  const [openMenu, setOpenMenu] = React.useState<null | 'model' | 'effort'>(null);

  const backendTarget = React.useMemo<BackendTargetRefV1>(
    () => ({ kind: 'builtInAgent', agentId: props.agentId }),
    [props.agentId],
  );

  // I6 / apps/ui/AGENTS.md L78: unopened pickers issue ZERO preflight model discovery RPCs!
  const preflightModels = useNewSessionPreflightModelsState({
    enabled: openMenu !== null,
    backendTarget,
    selectedMachineId: props.preflightMachineId,
    capabilityServerId: String(getActiveServerSnapshot().serverId ?? '').trim(),
  });

  const providerTitle = resolveBuiltInAgentTitle(props.agentId) ?? props.agentId;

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
        id: AUTO_PRESET_ITEM_ID,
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
    props.value.mode === 'custom' && props.value.modelId ? props.value.modelId : AUTO_PRESET_ITEM_ID;

  const selectedModelDetailLabel = React.useMemo(() => {
    if (props.value.mode !== 'custom' || !props.value.modelId) {
      return t('auditDiscussion.settings.autoPresetTitle');
    }
    const matched = discoveredModelItems.find((item) => item.id === props.value.modelId);
    return matched?.title ?? props.value.modelId;
  }, [discoveredModelItems, props.value.mode, props.value.modelId]);

  const effortChoices = React.useMemo(() => {
    if (props.agentId === 'agy') return [];
    const selectedModel = preflightModels.preflightModels?.availableModels?.find(
      (m) => m.id === props.value.modelId,
    );
    const effortOption = selectedModel?.modelOptions?.find((opt) => opt.id === 'reasoning_effort');
    if (effortOption?.options && effortOption.options.length > 0) {
      return effortOption.options;
    }
    return FALLBACK_EFFORT_CHOICES;
  }, [preflightModels.preflightModels?.availableModels, props.agentId, props.value.modelId]);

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

  const handleModelSelect = React.useCallback(
    (selectedId: string) => {
      if (selectedId === REFRESH_MODELS_DROPDOWN_ITEM_ID) {
        preflightModels.probe.onRefresh?.();
        return;
      }
      if (selectedId === AUTO_PRESET_ITEM_ID) {
        props.onChange({ mode: 'auto' });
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
              mode: 'custom',
              modelId: trimmed,
              ...(props.agentId !== 'agy' && props.value.sessionConfigOptionOverrides
                ? { sessionConfigOptionOverrides: props.value.sessionConfigOptionOverrides }
                : {}),
            });
          })(),
          { tag: 'AuditProviderTierPresetPicker.promptCustomModel' },
        );
        return;
      }

      const trimmedModel = String(selectedId ?? '').trim();
      if (!trimmedModel) return;
      props.onChange({
        mode: 'custom',
        modelId: trimmedModel,
        ...(props.agentId !== 'agy' && props.value.sessionConfigOptionOverrides
          ? { sessionConfigOptionOverrides: props.value.sessionConfigOptionOverrides }
          : {}),
      });
      setOpenMenu(null);
    },
    [preflightModels.probe, props],
  );

  const handleEffortSelect = React.useCallback(
    (selectedId: string) => {
      if (props.agentId === 'agy' || props.value.mode !== 'custom' || !props.value.modelId) {
        setOpenMenu(null);
        return;
      }
      const nextEffort = String(selectedId ?? '').trim();
      if (!nextEffort) {
        props.onChange({
          mode: 'custom',
          modelId: props.value.modelId,
        });
        setOpenMenu(null);
        return;
      }
      const now = Date.now();
      props.onChange({
        mode: 'custom',
        modelId: props.value.modelId,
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

  // R3: Antigravity (`agy`) embeds effort in modelId and must never expose a duplicate reasoning_effort control.
  const showEffortPicker = props.agentId !== 'agy' && props.value.mode === 'custom' && Boolean(props.value.modelId);

  return (
    <>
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
          title: providerTitle,
          subtitle: t('auditDiscussion.settings.modelSubtitle'),
          detailFormatter: () => selectedModelDetailLabel,
          itemProps: { testID: `audit-preset-${props.tier}-${props.agentId}-model-trigger` },
        }}
        items={modelMenuItems as any}
        onSelect={handleModelSelect}
      />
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
            detailFormatter: () =>
              effortChoices.find((c) => c.value === currentEffort)?.name
              ?? (currentEffort || t('auditDiscussion.settings.effortAutoLabel')),
            itemProps: { testID: `audit-preset-${props.tier}-${props.agentId}-effort-trigger` },
          }}
          items={effortMenuItems as any}
          onSelect={handleEffortSelect}
        />
      ) : null}
    </>
  );
});
