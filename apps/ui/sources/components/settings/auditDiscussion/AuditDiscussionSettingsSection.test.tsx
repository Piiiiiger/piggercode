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
          id: 'claude-opus-5-5',
          name: 'Opus 5.5',
          modelOptions: [
            {
              id: 'reasoning_effort',
              name: 'Thinking',
              type: 'select',
              currentValue: 'high',
              options: [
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

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
  DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));

vi.mock('@/components/ui/icons/Icon', () => ({
  Icon: (props: any) => React.createElement('Icon', props),
}));

describe('AuditDiscussionSettingsSection (U4)', () => {
  beforeEach(() => {
    discoverMachineModelsSpy.mockClear();
    settingsState.values = {
      auditDiscussionSettingsV1: structuredClone(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1),
      backendEnabledByTargetKey: {},
      recentMachinePaths: [],
    };
  });

  it('mounts all 6 provider-tier presets with zero preflight model probes while closed, saves model+effort with referential stability, and hides reasoning_effort for agy', async () => {
    const { AuditDiscussionSettingsSection } = await import('./AuditDiscussionSettingsSection');
    const screen = await renderSettingsView(React.createElement(AuditDiscussionSettingsSection));

    // I6: Unopened dropdowns MUST issue zero discoverMachineModels RPCs!
    expect(discoverMachineModelsSpy).not.toHaveBeenCalled();

    const dropdownsInitial = screen.root.findAllByType('DropdownMenu' as any);
    // 6 model dropdowns (standard/high x claude/codex/agy) when all are Auto
    expect(dropdownsInitial).toHaveLength(6);

    const highClaudeModelMenu = dropdownsInitial.find(
      (node) => node.props.itemTrigger?.itemProps?.testID === 'audit-preset-high-claude-model-trigger',
    );
    expect(highClaudeModelMenu).toBeDefined();

    // Opening the dropdown enables lazy model discovery
    await act(async () => {
      highClaudeModelMenu!.props.onOpenChange(true);
    });
    expect(discoverMachineModelsSpy).toHaveBeenCalledTimes(1);

    const prevStandardRef = (settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1)
      .presetsByTier.standard;

    // Select custom model on high/claude
    await act(async () => {
      highClaudeModelMenu!.props.onSelect('claude-opus-5-5');
    });

    const afterModelSave = settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1;
    expect(afterModelSave.presetsByTier.high.claude.mode).toBe('custom');
    expect(afterModelSave.presetsByTier.high.claude.modelId).toBe('claude-opus-5-5');
    // Unchanged `standard` tier reference preserved!
    expect(afterModelSave.presetsByTier.standard).toBe(prevStandardRef);

    // Effort dropdown now renders for custom high/claude
    const effortDropdown = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-preset-high-claude-effort-trigger');
    expect(effortDropdown).toBeDefined();

    await act(async () => {
      effortDropdown!.props.onSelect('xhigh');
    });

    const afterEffortSave = settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1;
    expect(
      afterEffortSave.presetsByTier.high.claude.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value,
    ).toBe('xhigh');

    // Select custom model on high/agy -> agy MUST NOT render a reasoning_effort dropdown!
    const highAgyModelMenu = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-preset-high-agy-model-trigger');
    expect(highAgyModelMenu).toBeDefined();

    await act(async () => {
      highAgyModelMenu!.props.onSelect('gemini-4-carbon-high');
    });

    const afterAgySave = settingsState.values.auditDiscussionSettingsV1 as AuditDiscussionSettingsV1;
    expect(afterAgySave.presetsByTier.high.agy).toEqual({
      mode: 'custom',
      modelId: 'gemini-4-carbon-high',
    });
    const agyEffortDropdown = screen.root
      .findAllByType('DropdownMenu' as any)
      .find((node) => node.props.itemTrigger?.itemProps?.testID === 'audit-preset-high-agy-effort-trigger');
    expect(agyEffortDropdown).toBeUndefined();
  });
});
