import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1, type AuditDiscussionSettingsV1 } from '@piggercode/protocol';

import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { createStorageModuleMock } from '@/dev/testkit/mocks/storage';

import { installSessionSettingsCommonModuleMocks } from '../session/sessionSettingsViewTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const discoverMachineModelsSpy = vi.hoisted(() =>
  vi.fn(async () => ({
    kind: 'success' as const,
    updatedAt: 1_000,
    staticFallback: false,
    value: {
      availableModels: [
        {
          id: 'gpt-5.4',
          name: 'GPT-5.4',
          modelOptions: [
            {
              id: 'reasoning_effort',
              name: 'Thinking',
              type: 'select',
              currentValue: 'medium',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'medium', name: 'Medium' },
                { value: 'high', name: 'High' },
                { value: 'xhigh', name: 'XHigh' },
              ],
            },
          ],
        },
      ],
    },
  })),
);

const settingsState = vi.hoisted(() => ({
  values: {} as Record<string, unknown>,
}));

vi.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
}));

vi.mock('@/sync/ops/modelDiscovery', () => ({
  discoverMachineModels: discoverMachineModelsSpy,
}));

vi.mock('@/sync/store/hooks', () => ({
  useAllMachines: () => [{ id: 'machine-1', metadata: { host: 'mac' } }],
}));

vi.mock('@/sync/domains/server/serverRuntime', () => ({
  getActiveServerSnapshot: () => ({ serverId: 'srv-1' }),
}));

installSessionSettingsCommonModuleMocks({
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
      translate: (key: string) => key,
    });
  },
  storage: async (importOriginal) =>
    createStorageModuleMock({
      importOriginal,
      overrides: {
        useSetting: ((key: string) => settingsState.values[key]) as any,
        useSettingMutable: ((key: string) => {
          const [value, setValue] = React.useState(() => settingsState.values[key]);
          return [
            value,
            (next: unknown) => {
              setValue((current: unknown) => {
                const resolved =
                  typeof next === 'function' ? (next as (v: unknown) => unknown)(current) : next;
                settingsState.values[key] = resolved;
                return resolved;
              });
            },
          ] as const;
        }) as any,
      },
    }),
});

vi.mock('@/components/ui/lists/ItemGroup', () => ({
  ItemGroup: (props: any) => React.createElement('ItemGroup', props, props.children),
}));

vi.mock('@/components/ui/lists/Item', () => ({
  Item: (props: any) => React.createElement('Item', props, props.rightElement ?? null, props.children ?? null),
}));

vi.mock('@/components/ui/forms/Switch', () => ({
  Switch: (props: any) => React.createElement('Switch', props),
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
  DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));

vi.mock('@/components/ui/icons/Icon', () => ({
  Icon: (props: any) => React.createElement('Icon', props),
}));

describe('AuditDiscussionSettingsSection (Tier Auditor Slots)', () => {
  beforeEach(() => {
    discoverMachineModelsSpy.mockClear();
    settingsState.values = {
      auditDiscussionSettingsV1: structuredClone(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1),
      backendEnabledByTargetKey: {},
      recentMachinePaths: [],
    };
  });

  it('configures defaultEnabled and standard/high auditor slots with zero unopened model probes, hides effort for agy, and allows disabling high slot2', async () => {
    const { AuditDiscussionSettingsSection } = await import('./AuditDiscussionSettingsSection');
    const screen = await renderSettingsView(React.createElement(AuditDiscussionSettingsSection));

    // Unopened dropdowns MUST issue zero discoverMachineModels RPCs!
    expect(discoverMachineModelsSpy).not.toHaveBeenCalled();

    // Toggle defaultEnabled switch
    const defaultSwitch = screen.root
      .findAllByType('Switch' as any)
      .find((node) => node.props.testID === 'audit-default-enabled-switch');
    expect(defaultSwitch).toBeDefined();

    const prevSlotsRef = (settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1).slotsByTier;
    await act(async () => {
      defaultSwitch!.props.onValueChange(true);
    });
    const afterDefaultSave = settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1;
    expect(afterDefaultSave.defaultEnabled).toBe(true);
    expect(afterDefaultSave.slotsByTier).toBe(prevSlotsRef);

    // Select Codex on standard slot1 (modelMode defaults to 'auto') -> effort picker is already available on Auto!
    const stdTargetMenu = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-slot-standard-slot1-target-trigger');
    expect(stdTargetMenu).toBeDefined();

    await act(async () => {
      stdTargetMenu!.props.onSelect('codex');
    });
    expect(discoverMachineModelsSpy).not.toHaveBeenCalled();

    const stdAutoEffortMenu = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-slot-standard-slot1-effort-trigger');
    expect(stdAutoEffortMenu).toBeDefined();

    await act(async () => {
      stdAutoEffortMenu!.props.onSelect('xhigh');
    });
    expect(
      (settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1).slotsByTier.standard.slot1,
    ).toMatchObject({
      targetMode: 'provider',
      agentId: 'codex',
      modelMode: 'auto',
    });
    expect(
      (settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1).slotsByTier.standard.slot1
        .sessionConfigOptionOverrides?.overrides.reasoning_effort?.value,
    ).toBe('xhigh');

    // Now model dropdown appears for standard slot1; opening it triggers lazy model probe
    const stdModelMenu = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-slot-standard-slot1-model-trigger');
    expect(stdModelMenu).toBeDefined();

    await act(async () => {
      stdModelMenu!.props.onOpenChange(true);
    });
    expect(discoverMachineModelsSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      stdModelMenu!.props.onSelect('gpt-5.4');
    });

    const stdEffortMenu = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-slot-standard-slot1-effort-trigger');
    expect(stdEffortMenu).toBeDefined();

    await act(async () => {
      stdEffortMenu!.props.onSelect('high');
    });

    const afterStdSave = settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1;
    expect(afterStdSave.slotsByTier.standard.slot1).toMatchObject({
      targetMode: 'provider',
      agentId: 'codex',
      modelMode: 'custom',
      modelId: 'gpt-5.4',
    });
    expect(
      afterStdSave.slotsByTier.standard.slot1.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value,
    ).toBe('high');

    // Switching model back to Auto ('__auto__') preserves the user's chosen effort override!
    await act(async () => {
      stdModelMenu!.props.onSelect('__auto__');
    });
    const afterBackToAuto = settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1;
    expect(afterBackToAuto.slotsByTier.standard.slot1.modelMode).toBe('auto');
    expect(
      afterBackToAuto.slotsByTier.standard.slot1.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value,
    ).toBe('high');

    // Select agy on high slot1 -> custom model -> MUST NOT render effort picker!
    const highSlot1Target = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-slot-high-slot1-target-trigger');
    await act(async () => {
      highSlot1Target!.props.onSelect('agy');
    });
    const highSlot1Model = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-slot-high-slot1-model-trigger');
    await act(async () => {
      highSlot1Model!.props.onSelect('gemini-4-carbon-high');
    });
    const highSlot1Effort = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-slot-high-slot1-effort-trigger');
    expect(highSlot1Effort).toBeUndefined();

    // Disable high slot2 ('off')
    const highSlot2Target = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-slot-high-slot2-target-trigger');
    await act(async () => {
      highSlot2Target!.props.onSelect('off');
    });
    const afterHighSave = settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1;
    expect(afterHighSave.slotsByTier.high.slot2.targetMode).toBe('off');
  });
});
