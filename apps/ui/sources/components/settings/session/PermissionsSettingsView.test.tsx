import * as React from 'react';
import { buildBackendTargetKey } from '@piggercode/protocol';
import { describe, expect, it, vi } from 'vitest';

import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';

import { installSessionSettingsCommonModuleMocks } from './sessionSettingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const claudeKey = buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'claude' });
const codexKey = buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' });
const store = vi.fn();

installSessionSettingsCommonModuleMocks({
    storage: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                useSettingMutable: (name: string) => name === 'sessionDefaultPermissionModeByTargetKey'
                    ? [{ [claudeKey]: 'plan' }, store]
                    : [null, vi.fn()],
            },
        });
    },
});

vi.mock('@/agents/hooks/useEnabledAgentIds', () => ({
    useEnabledAgentIds: () => ['claude', 'codex'],
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Record<string, unknown>) => React.createElement('DropdownMenu', props),
}));

describe('PermissionsSettingsView', () => {
    it('offers the modes of each agent and stores a choice without touching the other agents', async () => {
        const { PermissionsSettingsView } = await import('./PermissionsSettingsView');
        const screen = await renderSettingsView(React.createElement(PermissionsSettingsView));
        const [claude, codex] = screen.findAllByType('DropdownMenu' as never);

        expect(claude?.props.selectedId).toBe('plan');
        expect(codex?.props.selectedId).toBe('default');
        const modes = codex?.props.items.map((item: { id: string }) => item.id);
        expect(modes).toContain('read-only');
        expect(modes).not.toContain('acceptEdits');

        codex?.props.onSelect('read-only');

        expect(store).toHaveBeenCalledWith({ [claudeKey]: 'plan', [codexKey]: 'read-only' });
    });
});
