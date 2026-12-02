import * as React from 'react';
import {
  AUDIT_AGENT_IDS,
  coerceAuditDiscussionSettingsV1,
  type AuditAgentId,
  type AuditDiscussionSettingsV1,
  type AuditImportanceTier,
  type AuditProviderPresetV1,
} from '@piggercode/protocol';

import { resolvePreferredMachineId } from '@/components/settings/pickers/resolvePreferredMachineId';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useSetting, useSettingMutable } from '@/sync/domains/state/storage';
import { useAllMachines } from '@/sync/store/hooks';
import { t } from '@/text';

import { AuditProviderTierPresetPicker } from './AuditProviderTierPresetPicker';

function presetsEqual(a: AuditProviderPresetV1, b: AuditProviderPresetV1): boolean {
  if (a === b) return true;
  if (a.mode !== b.mode || a.modelId !== b.modelId) return false;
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
      && (rawSettings as Partial<AuditDiscussionSettingsV1>).presetsByTier
        ? (rawSettings as AuditDiscussionSettingsV1)
        : null;
    const baseline = prevRef.current ?? rawCandidate;
    if (!baseline) {
      prevRef.current = parsed;
      return parsed;
    }

    const reconcileTier = (tier: AuditImportanceTier) => {
      const nextTier = parsed.presetsByTier[tier];
      const baseTier = baseline.presetsByTier?.[tier];
      if (!baseTier) return nextTier;
      const claude = presetsEqual(baseTier.claude, nextTier.claude) ? baseTier.claude : nextTier.claude;
      const codex = presetsEqual(baseTier.codex, nextTier.codex) ? baseTier.codex : nextTier.codex;
      const agy = presetsEqual(baseTier.agy, nextTier.agy) ? baseTier.agy : nextTier.agy;
      if (claude === baseTier.claude && codex === baseTier.codex && agy === baseTier.agy) {
        return baseTier;
      }
      return { claude, codex, agy };
    };

    const standard = reconcileTier('standard');
    const high = reconcileTier('high');
    if (standard === baseline.presetsByTier?.standard && high === baseline.presetsByTier?.high) {
      prevRef.current = baseline;
      return baseline;
    }
    const next: AuditDiscussionSettingsV1 = {
      v: 1,
      presetsByTier: { standard, high },
    };
    prevRef.current = next;
    return next;
  }, [rawSettings]);

  const updatePreset = React.useCallback(
    (tier: AuditImportanceTier, agentId: AuditAgentId, nextPreset: AuditProviderPresetV1) => {
      const currentTier = settings.presetsByTier[tier];
      if (presetsEqual(currentTier[agentId], nextPreset)) return;
      setRawSettings({
        v: 1,
        presetsByTier: {
          ...settings.presetsByTier,
          [tier]: {
            ...currentTier,
            [agentId]: nextPreset,
          },
        },
      });
    },
    [setRawSettings, settings],
  );

  return (
    <>
      <ItemGroup
        title={t('auditDiscussion.settings.standardGroupTitle')}
        footer={t('auditDiscussion.settings.standardGroupFooter')}
      >
        {AUDIT_AGENT_IDS.map((agentId) => (
          <AuditProviderTierPresetPicker
            key={`standard-${agentId}`}
            tier="standard"
            agentId={agentId}
            value={settings.presetsByTier.standard[agentId]}
            onChange={(next) => updatePreset('standard', agentId, next)}
            preflightMachineId={preflightMachineId}
            popoverBoundaryRef={props.popoverBoundaryRef}
          />
        ))}
      </ItemGroup>

      <ItemGroup
        title={t('auditDiscussion.settings.highGroupTitle')}
        footer={t('auditDiscussion.settings.highGroupFooter')}
      >
        {AUDIT_AGENT_IDS.map((agentId) => (
          <AuditProviderTierPresetPicker
            key={`high-${agentId}`}
            tier="high"
            agentId={agentId}
            value={settings.presetsByTier.high[agentId]}
            onChange={(next) => updatePreset('high', agentId, next)}
            preflightMachineId={preflightMachineId}
            popoverBoundaryRef={props.popoverBoundaryRef}
          />
        ))}
      </ItemGroup>
    </>
  );
});
