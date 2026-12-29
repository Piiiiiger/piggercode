import { beforeEach, describe, expect, it, vi } from 'vitest';

import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import {
    loadAccountSettings,
    loadPendingAccountSettings,
    saveAccountSettings,
} from '@/sync/domains/state/accountSettingsPersistence';
import { clearPersistence } from '@/sync/domains/state/persistence';

const store = vi.hoisted(() => new Map<string, string>());

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return store.get(key);
        }

        set(key: string, value: string) {
            store.set(key, value);
        }

        delete(key: string) {
            store.delete(key);
        }

        clearAll() {
            store.clear();
        }
    }

    return { MMKV };
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
        translateLoose: (key: string) => key,
        getPreferredLanguage: () => 'en',
    });
});

import { createSettingsDomain } from './settings';

type ScopedSettingsDomain = ReturnType<typeof createSettingsDomain> & Readonly<{
    settingsScope: AccountSettingsScope | null;
    activateSettingsScope?: (scope: AccountSettingsScope, legacyScopes?: readonly AccountSettingsScope[]) => void;
    applySettingsForScope?: (scope: AccountSettingsScope, settings: Settings, version: number) => void;
    replaceSettingsForScope?: (scope: AccountSettingsScope, settings: Settings, version: number) => void;
    clearSettingsScope?: () => void;
}>;

type TestState = ScopedSettingsDomain & Readonly<{
    sessions: {};
    sessionListRenderables: {};
    machines: {};
    machineDisplayById: {};
    sessionListViewData: null;
    sessionListViewDataByServerId: {};
}>;

function createTestStore(): { getState: () => TestState; state: TestState } {
    let state = {
        sessions: {},
        sessionListRenderables: {},
        machines: {},
        machineDisplayById: {},
        sessionListViewData: null,
        sessionListViewDataByServerId: {},
    } as TestState;

    const set = (updater: ((state: TestState) => Partial<TestState> | TestState) | Partial<TestState>) => {
        const next = typeof updater === 'function' ? updater(state) : updater;
        state = { ...state, ...next };
    };
    const get = () => state;
    const domain = createSettingsDomain<TestState>({ set, get });
    state = { ...state, ...(domain as ScopedSettingsDomain) };

    return {
        getState: () => state,
        state,
    };
}

function requireScopedMethods(state: ScopedSettingsDomain): asserts state is ScopedSettingsDomain & Required<Pick<
    ScopedSettingsDomain,
    'activateSettingsScope' | 'applySettingsForScope' | 'replaceSettingsForScope' | 'clearSettingsScope'
>> {
    expect(state.activateSettingsScope, 'settings domain should expose activateSettingsScope').toBeTypeOf('function');
    expect(state.applySettingsForScope, 'settings domain should expose applySettingsForScope').toBeTypeOf('function');
    expect(state.replaceSettingsForScope, 'settings domain should expose replaceSettingsForScope').toBeTypeOf('function');
    expect(state.clearSettingsScope, 'settings domain should expose clearSettingsScope').toBeTypeOf('function');
}

describe('createSettingsDomain scoped account settings', () => {
    const scopeA = { serverId: 'server-a', accountId: 'account-a' };
    const scopeB = { serverId: 'server-b', accountId: 'account-b' };

    beforeEach(() => {
        clearPersistence();
    });

    it('hydrates the active projection when switching to a lower-version settings scope', () => {
        saveAccountSettings(scopeA, { ...settingsDefaults, useMachinePickerSearch: true }, 9);
        saveAccountSettings(scopeB, { ...settingsDefaults, useMachinePickerSearch: false, hideInactiveSessions: true }, 4);

        const { getState } = createTestStore();
        requireScopedMethods(getState());

        getState().activateSettingsScope(scopeA);
        expect(getState().settingsScope).toEqual(scopeA);
        expect(getState().settingsVersion).toBe(9);
        expect(getState().settings.useMachinePickerSearch).toBe(true);

        getState().activateSettingsScope(scopeB);
        expect(getState().settingsScope).toEqual(scopeB);
        expect(getState().settingsVersion).toBe(4);
        expect(getState().settings.useMachinePickerSearch).toBe(false);
        expect(getState().settings.hideInactiveSessions).toBe(true);
    });

    it('preserves migrated account-scoped preferences and pending settings while leaving unrelated legacy local settings behind on first scoped activation', () => {
        store.set('settings', JSON.stringify({
            settings: {
                ...settingsDefaults,
                useMachinePickerSearch: true,
                lastUsedAgent: 'codex',
                mobileWorkspaceExperienceV1: 'classic',
                terminalConnectLegacySecretExportEnabled: true,
            },
            version: 22,
        }));
        store.set('pending-settings', JSON.stringify({ useMachinePickerSearch: true, wrapLinesInDiffs: true }));

        const { getState } = createTestStore();
        requireScopedMethods(getState());

        getState().activateSettingsScope(scopeA);

        expect(getState().settingsScope).toEqual(scopeA);
        expect(getState().settingsVersion).toBeNull();
        expect(getState().settings.lastUsedAgent).toBe('codex');
        expect(getState().settings.mobileWorkspaceExperienceV1).toBe('classic');
        expect(getState().settings.terminalConnectLegacySecretExportEnabled).toBe(true);
        expect(getState().settings.useMachinePickerSearch).toBe(settingsDefaults.useMachinePickerSearch);
        expect(store.has('settings')).toBe(false);
        expect(store.has('pending-settings')).toBe(false);
        expect(loadAccountSettings(scopeA)).toMatchObject({
            settings: expect.objectContaining({
                lastUsedAgent: 'codex',
                mobileWorkspaceExperienceV1: 'classic',
                terminalConnectLegacySecretExportEnabled: true,
                useMachinePickerSearch: settingsDefaults.useMachinePickerSearch,
            }),
            version: null,
        });
        expect(loadPendingAccountSettings(scopeA)).toEqual({ useMachinePickerSearch: true, wrapLinesInDiffs: true });
    });

    it('does not re-migrate legacy settings over an existing scoped settings cache', () => {
        store.set('settings', JSON.stringify({
            settings: {
                ...settingsDefaults,
                lastUsedAgent: 'codex',
            },
            version: 10,
        }));

        const { getState } = createTestStore();
        requireScopedMethods(getState());

        getState().activateSettingsScope(scopeA);
        expect(getState().settings.lastUsedAgent).toBe('codex');

        store.set('settings', JSON.stringify({
            settings: {
                ...settingsDefaults,
                useMachinePickerSearch: true,
                lastUsedAgent: 'claude',
            },
            version: 99,
        }));
        store.set('pending-settings', JSON.stringify({ useMachinePickerSearch: true }));

        getState().activateSettingsScope(scopeA);

        expect(getState().settings.lastUsedAgent).toBe('codex');
        expect(getState().settings.useMachinePickerSearch).toBe(settingsDefaults.useMachinePickerSearch);
        expect(store.has('settings')).toBe(false);
        expect(store.has('pending-settings')).toBe(false);
        expect(loadAccountSettings(scopeA)).toMatchObject({
            settings: expect.objectContaining({
                lastUsedAgent: 'codex',
                useMachinePickerSearch: settingsDefaults.useMachinePickerSearch,
            }),
            version: null,
        });
    });

    it('ignores older remote settings only within the same scope', () => {
        const { getState } = createTestStore();
        requireScopedMethods(getState());

        getState().activateSettingsScope(scopeA);
        getState().applySettingsForScope(scopeA, { ...settingsDefaults, useMachinePickerSearch: true }, 5);
        getState().applySettingsForScope(scopeA, { ...settingsDefaults, useMachinePickerSearch: false }, 4);

        expect(getState().settingsVersion).toBe(5);
        expect(getState().settings.useMachinePickerSearch).toBe(true);
    });

    it('does not let a stale different-scope update mutate the active projection', () => {
        const { getState } = createTestStore();
        requireScopedMethods(getState());

        getState().activateSettingsScope(scopeA);
        getState().applySettingsForScope(scopeA, { ...settingsDefaults, useMachinePickerSearch: true }, 5);
        getState().applySettingsForScope(scopeB, { ...settingsDefaults, useMachinePickerSearch: false, hideInactiveSessions: true }, 10);

        expect(getState().settingsScope).toEqual(scopeA);
        expect(getState().settingsVersion).toBe(5);
        expect(getState().settings.useMachinePickerSearch).toBe(true);
        expect(loadAccountSettings(scopeB)).toMatchObject({
            settings: expect.objectContaining({ hideInactiveSessions: true }),
            version: 10,
        });
    });

    it('persists local settings writes only to the active settings scope', () => {
        saveAccountSettings(scopeB, { ...settingsDefaults, useMachinePickerSearch: false }, 2);

        const { getState } = createTestStore();
        requireScopedMethods(getState());

        getState().activateSettingsScope(scopeA);
        getState().applySettingsLocal({ useMachinePickerSearch: true });

        expect(loadAccountSettings(scopeA)).toMatchObject({
            settings: expect.objectContaining({ useMachinePickerSearch: true }),
            version: 0,
        });
        expect(loadAccountSettings(scopeB)).toMatchObject({
            settings: expect.objectContaining({ useMachinePickerSearch: false }),
            version: 2,
        });
    });
});
