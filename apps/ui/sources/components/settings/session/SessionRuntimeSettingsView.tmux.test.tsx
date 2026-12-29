import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView, type SettingsViewHarness } from '@/dev/testkit/harness/settingsViewHarness';
import { createStorageModuleMock } from '@/dev/testkit/mocks/storage';
import { settingsParse } from '@/sync/domains/settings/settings';

import { installSessionSettingsCommonModuleMocks } from './sessionSettingsViewTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const settingsState = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));

installSessionSettingsCommonModuleMocks({
    storage: async (importOriginal) => createStorageModuleMock({
        importOriginal,
        overrides: {
            useSetting: ((key: string) => settingsState.values[key]) as unknown as typeof import('@/sync/domains/state/storage')['useSetting'],
            useSettingMutable: ((key: string) => [
                settingsState.values[key],
                (next: unknown) => { settingsState.values[key] = next; },
            ]) as unknown as typeof import('@/sync/domains/state/storage')['useSettingMutable'],
        },
    }),
});

vi.mock('@/sync/store/settingsWriters', () => ({
    useApplySettings: () => (patch: Record<string, unknown>) => { Object.assign(settingsState.values, patch); },
}));

vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemList: (props: any) => React.createElement('ItemList', props, props.children),
}));
vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: (props: any) => React.createElement('ItemGroup', props, props.children),
}));
vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: any) => React.createElement('Item', props),
}));
vi.mock('@/components/ui/forms/Switch', () => ({ Switch: () => null }));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));
vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
    TextInput: (props: any) => React.createElement('TextInput', props),
}));

function tmuxMenu(screen: SettingsViewHarness) {
    const menu = screen.findAll((node) => (
        node.props?.itemTrigger?.itemProps?.testID === 'settings-session-terminal-host-item'
    ))[0];
    if (!menu) throw new Error('tmux menu not rendered');
    return menu;
}

function hasTmuxDetails(screen: SettingsViewHarness): boolean {
    return screen.findAll((node) => node.props?.testID === 'settings-session-tmux-sessionName-input').length > 0;
}

async function renderRuntimeSettings() {
    const mod = await import('./SessionRuntimeSettingsView');
    return await renderSettingsView(React.createElement(mod.default));
}

describe('SessionRuntimeSettingsView tmux', () => {
    beforeEach(() => {
        settingsState.values = { ...settingsParse({}) };
    });

    it('offers PiggerCode’s own tmux and a custom one, and stores the choice', async () => {
        const screen = await renderRuntimeSettings();
        expect(tmuxMenu(screen).props.selectedId).toBe('none');
        expect(tmuxMenu(screen).props.items.map((item: { id: string }) => item.id)).toEqual(['none', 'tmux']);
        expect(hasTmuxDetails(screen)).toBe(false);

        await act(async () => {
            tmuxMenu(screen).props.onSelect('tmux');
        });
        expect(settingsState.values).toMatchObject({ sessionTerminalHost: 'tmux', sessionUseTmux: true });

        const custom = await renderRuntimeSettings();
        expect(tmuxMenu(custom).props.selectedId).toBe('tmux');
        expect(hasTmuxDetails(custom)).toBe(true);
    });

    it('shows PiggerCode’s own tmux for a choice of an earlier version', async () => {
        settingsState.values = { ...settingsParse({ sessionTerminalHost: 'herdr', sessionUseTmux: false }) };
        const screen = await renderRuntimeSettings();
        expect(tmuxMenu(screen).props.selectedId).toBe('none');
        expect(hasTmuxDetails(screen)).toBe(false);
    });
});
