import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { AIBackendProfileSchema, type AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { buildBackendTargetKey } from '@piggercode/protocol';
import { renderScreen } from '@/dev/testkit';
import { installProfileEditFormModuleMocks } from './profileEditFormTestHelpers';
import { ProfileEditForm } from './ProfileEditForm';
import type { ProfileEditFormProps } from './ProfileEditForm';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installProfileEditFormModuleMocks({
    storageModule: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSetting: () => ({}),
            useAllMachines: () => [],
            useMachine: () => null,
            useSettings: () => ({}),
            useSettingMutable: (key: string) => {
                if (key === 'favoriteMachines') return [[], vi.fn()] as const;
                if (key === 'secrets') return [[], vi.fn()] as const;
                if (key === 'secretBindingsByProfileId') return [{}, vi.fn()] as const;
                return [[], vi.fn()] as const;
            },
        });
    },
});

vi.mock('@/agents/hooks/useEnabledAgentIds', () => ({
    useEnabledAgentIds: () => ['codex'],
}));

vi.mock('@/agents/catalog/catalog', () => ({
    AGENT_IDS: ['codex'],
    DEFAULT_AGENT_ID: 'codex',
    getAgentCore: () => ({
        sessionStorage: { direct: true, persisted: true },
        permissions: { modeGroup: 'codexLike' },
        ui: { agentPickerIconName: 'terminal-outline' },
        displayNameKey: 'agent.codex',
    }),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: () => null,
}));

function buildProfile(overrides: Record<string, unknown> = {}): AIBackendProfile {
    return AIBackendProfileSchema.parse({
        id: 'p1',
        name: 'P',
        environmentVariables: [],
        defaultPermissionModeByAgent: {},
        defaultPermissionModeByTargetKey: {},
        defaultPersistenceModeByAgent: { codex: 'direct' },
        defaultPersistenceModeByTargetKey: {},
        compatibility: { codex: true, claude: true },
        compatibilityByTargetKey: {
            'agent:codex': true,
            'agent:claude': true,
        },
        envVarRequirements: [],
        isBuiltIn: false,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
        ...overrides,
    });
}

describe('ProfileEditForm saving', () => {
    it('keeps what the profile holds, also what this form does not show', async () => {
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn<ProfileEditFormProps['onSave']>(() => true);

        await renderScreen(React.createElement(ProfileEditForm, {
                    profile: buildProfile({
                        defaultPermissionModeByTargetKey: {
                            'agent:codex': 'read-only',
                            ['agent:claude']: 'safe-yolo',
                        },
                        defaultPersistenceModeByTargetKey: {
                            'agent:codex': 'direct',
                            ['agent:claude']: 'persisted',
                        },
                        compatibilityByTargetKey: {
                            'agent:codex': true,
                            ['agent:claude']: true,
                        },
                        codingPromptBehaviorV1: { v: 1, sessionTitleUpdates: 'initial', responseOptions: 'disabled' },
                        authMode: 'machineLogin',
                        requiresMachineLoginTargetKey: 'agent:claude',
                    }),
                    machineId: null,
                    onSave,
                    onCancel: vi.fn(),
                    saveRef,
                }));

        expect(saveRef.current).toBeTruthy();
        const result = saveRef.current?.();
        expect(result).toBe(true);
        expect(onSave.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
            compatibilityByTargetKey: {
                'agent:codex': true,
                ['agent:claude']: true,
            },
            defaultPermissionModeByTargetKey: {
                'agent:codex': 'read-only',
                ['agent:claude']: 'safe-yolo',
            },
            defaultPersistenceModeByTargetKey: {
                'agent:codex': 'direct',
                ['agent:claude']: 'persisted',
            },
            codingPromptBehaviorV1: { v: 1, sessionTitleUpdates: 'initial', responseOptions: 'disabled' },
            authMode: 'machineLogin',
            requiresMachineLoginTargetKey: 'agent:claude',
        }));
    });

    it('does not mirror canonical built-in defaults back into legacy profile fields on save', async () => {
        const saveRef = { current: null as null | (() => boolean) };
        const onSave = vi.fn<ProfileEditFormProps['onSave']>(() => true);

        await renderScreen(React.createElement(ProfileEditForm, {
                    profile: buildProfile({
                        defaultPermissionModeByAgent: {},
                        defaultPersistenceModeByAgent: {},
                        compatibility: {},
                        defaultPermissionModeByTargetKey: {
                            [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: 'read-only',
                        },
                        defaultPersistenceModeByTargetKey: {
                            [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: 'direct',
                        },
                        compatibilityByTargetKey: {
                            [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: true,
                        },
                    }),
                    machineId: null,
                    onSave,
                    onCancel: vi.fn(),
                    saveRef,
                }));

        expect(saveRef.current).toBeTruthy();
        const result = saveRef.current?.();
        expect(result).toBe(true);
        expect(onSave).toHaveBeenCalledTimes(1);
        const saved = onSave.mock.calls[0]?.[0];
        expect(saved).toBeTruthy();
        expect(saved).toEqual(expect.objectContaining({
            compatibility: {},
            compatibilityByTargetKey: {
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: true,
            },
            defaultPermissionModeByTargetKey: {
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: 'read-only',
            },
            defaultPersistenceModeByTargetKey: {
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: 'direct',
            },
        }));
        expect(saved!.defaultPermissionModeByAgent).toEqual({});
        expect(saved!.defaultPersistenceModeByAgent).toEqual({});
        expect('defaultSessionType' in saved!).toBe(false);
    });
});
