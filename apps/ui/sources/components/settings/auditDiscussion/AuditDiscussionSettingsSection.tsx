import * as React from 'react';
import {
  coerceAuditDiscussionSettingsV1,
  type AuditDiscussionSettingsV1,
  type AuditSlotConfigV1,
} from '@piggercode/protocol';

import { resolvePreferredMachineId } from '@/components/settings/pickers/resolvePreferredMachineId';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useSetting, useSettingMutable } from '@/sync/domains/state/storage';
import { useAllMachines } from '@/sync/store/hooks';
import { t } from '@/text';

import { AuditSlotPresetPicker } from './AuditProviderTierPresetPicker';

function slotsEqual(a: AuditSlotConfigV1, b: AuditSlotConfigV1): boolean {
  if (a === b) return true;
  if (a.targetMode !== b.targetMode) return false;
  if ((a.agentId ?? null) !== (b.agentId ?? null)) return false;
  if (a.modelMode !== b.modelMode) return false;
  if ((a.modelId ?? null) !== (b.modelId ?? null)) return false;
  const effA = a.sessionConfigOptionOverrides?.overrides?.reasoning_effort?.value ?? null;
  const effB = b.sessionConfigOptionOverrides?.overrides?.reasoning_effort?.value ?? null;
  return effA === effB;
}

export const AuditDiscussionSettingsSection = React.memo(function AuditDiscussionSettingsSection(
  props: Readonly<{
    popoverBoundaryRef?: React.RefObject<any> | null;
  }>,
) {
  const [rawSettings, setRawSettings] = useSettingMutable('auditDiscussionSettingsV1');
  const machines = useAllMachines();
  const recentMachinePaths = useSetting('recentMachinePaths') as any[] | undefined;

  const preflightMachineId = React.useMemo(() => {
    return resolvePreferredMachineId({
      machines,
      recentMachinePaths: Array.isArray(recentMachinePaths) ? recentMachinePaths : [],
    });
  }, [machines, recentMachinePaths]);

  const prevRef = React.useRef<AuditDiscussionSettingsV1 | null>(null);
  const settings = React.useMemo<AuditDiscussionSettingsV1>(() => {
    const parsed = coerceAuditDiscussionSettingsV1(rawSettings);
    const rawCandidate =
      rawSettings
      && typeof rawSettings === 'object'
      && !Array.isArray(rawSettings)
      && (rawSettings as Partial<AuditDiscussionSettingsV1>).slotsByTier
        ? (rawSettings as AuditDiscussionSettingsV1)
        : null;
    const baseline = prevRef.current ?? rawCandidate;
    if (!baseline || !baseline.slotsByTier) {
      prevRef.current = parsed;
      return parsed;
    }

    const baseStdSlot1 = baseline.slotsByTier.standard?.slot1;
    const nextStdSlot1 =
      baseStdSlot1 && slotsEqual(baseStdSlot1, parsed.slotsByTier.standard.slot1)
        ? baseStdSlot1
        : parsed.slotsByTier.standard.slot1;
    const standard =
      nextStdSlot1 === baseStdSlot1 ? baseline.slotsByTier.standard : { slot1: nextStdSlot1 };

    const baseHighSlot1 = baseline.slotsByTier.high?.slot1;
    const baseHighSlot2 = baseline.slotsByTier.high?.slot2;
    const nextHighSlot1 =
      baseHighSlot1 && slotsEqual(baseHighSlot1, parsed.slotsByTier.high.slot1)
        ? baseHighSlot1
        : parsed.slotsByTier.high.slot1;
    const nextHighSlot2 =
      baseHighSlot2 && slotsEqual(baseHighSlot2, parsed.slotsByTier.high.slot2)
        ? baseHighSlot2
        : parsed.slotsByTier.high.slot2;
    const high =
      nextHighSlot1 === baseHighSlot1 && nextHighSlot2 === baseHighSlot2
        ? baseline.slotsByTier.high
        : { slot1: nextHighSlot1, slot2: nextHighSlot2 };

    const slotsByTier =
      standard === baseline.slotsByTier.standard && high === baseline.slotsByTier.high
        ? baseline.slotsByTier
        : { standard, high };

    if (
      slotsByTier === baseline.slotsByTier
      && parsed.defaultEnabled === baseline.defaultEnabled
    ) {
      prevRef.current = baseline;
      return baseline;
    }

    const next: AuditDiscussionSettingsV1 = {
      ...parsed,
      slotsByTier,
      presetsByTier: baseline.presetsByTier ?? parsed.presetsByTier,
    };
    prevRef.current = next;
    return next;
  }, [rawSettings]);

  const handleToggleDefaultEnabled = React.useCallback(
    (nextEnabled: boolean) => {
      if (settings.defaultEnabled === nextEnabled) return;
      setRawSettings({
        ...settings,
        defaultEnabled: nextEnabled,
      });
    },
    [setRawSettings, settings],
  );

  const updateStandardSlot1 = React.useCallback(
    (nextSlot: AuditSlotConfigV1) => {
      if (slotsEqual(settings.slotsByTier.standard.slot1, nextSlot)) return;
      setRawSettings({
        ...settings,
        slotsByTier: {
          ...settings.slotsByTier,
          standard: { slot1: nextSlot },
        },
      });
    },
    [setRawSettings, settings],
  );

  const updateHighSlot = React.useCallback(
    (slotKey: 'slot1' | 'slot2', nextSlot: AuditSlotConfigV1) => {
      if (slotsEqual(settings.slotsByTier.high[slotKey], nextSlot)) return;
      setRawSettings({
        ...settings,
        slotsByTier: {
          ...settings.slotsByTier,
          high: {
            ...settings.slotsByTier.high,
            [slotKey]: nextSlot,
          },
        },
      });
    },
    [setRawSettings, settings],
  );

  const updateHighSlot1 = React.useCallback(
    (nextSlot: AuditSlotConfigV1) => {
      updateHighSlot('slot1', nextSlot);
    },
    [updateHighSlot],
  );

  const updateHighSlot2 = React.useCallback(
    (nextSlot: AuditSlotConfigV1) => {
      updateHighSlot('slot2', nextSlot);
    },
    [updateHighSlot],
  );

  return (
    <>
      <ItemGroup
        title={t('auditDiscussion.settings.defaultBehaviorGroupTitle')}
        footer={t('auditDiscussion.settings.defaultBehaviorGroupFooter')}
      >
        <Item
          testID="audit-default-enabled-item"
          title={t('auditDiscussion.settings.defaultEnabledTitle')}
          subtitle={t('auditDiscussion.settings.defaultEnabledSubtitle')}
          showChevron={false}
          onPress={() => handleToggleDefaultEnabled(!settings.defaultEnabled)}
          rightElement={
            <Switch
              testID="audit-default-enabled-switch"
              value={settings.defaultEnabled}
              onValueChange={handleToggleDefaultEnabled}
            />
          }
        />
      </ItemGroup>
      <ItemGroup
        title={t('auditDiscussion.settings.standardGroupTitle')}
        footer={t('auditDiscussion.settings.standardGroupFooter')}
      >
        <AuditSlotPresetPicker
          tier="standard"
          slotKey="slot1"
          title={t('auditDiscussion.settings.standardSlot1Title')}
          subtitle={t('auditDiscussion.settings.standardSlot1Subtitle')}
          value={settings.slotsByTier.standard.slot1}
          onChange={updateStandardSlot1}
          preflightMachineId={preflightMachineId}
          popoverBoundaryRef={props.popoverBoundaryRef}
        />
      </ItemGroup>
      <ItemGroup
        title={t('auditDiscussion.settings.highGroupTitle')}
        footer={t('auditDiscussion.settings.highGroupFooter')}
      >
        <AuditSlotPresetPicker
          tier="high"
          slotKey="slot1"
          title={t('auditDiscussion.settings.highSlot1Title')}
          subtitle={t('auditDiscussion.settings.highSlot1Subtitle')}
          value={settings.slotsByTier.high.slot1}
          onChange={updateHighSlot1}
          preflightMachineId={preflightMachineId}
          popoverBoundaryRef={props.popoverBoundaryRef}
        />
        <AuditSlotPresetPicker
          tier="high"
          slotKey="slot2"
          allowOff={true}
          title={t('auditDiscussion.settings.highSlot2Title')}
          subtitle={t('auditDiscussion.settings.highSlot2Subtitle')}
          value={settings.slotsByTier.high.slot2}
          onChange={updateHighSlot2}
          preflightMachineId={preflightMachineId}
          popoverBoundaryRef={props.popoverBoundaryRef}
        />
      </ItemGroup>
    </>
  );
});
