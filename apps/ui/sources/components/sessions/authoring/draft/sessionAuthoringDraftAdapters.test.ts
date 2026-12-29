import { describe, expect, it } from 'vitest';
import { buildBackendTargetKey } from '@piggercode/protocol';

import {
    buildLiveNewSessionAuthoringDraftFromResolvedInputs,
    buildNewSessionAuthoringDraft,
    buildNewSessionAuthoringDraftFromResolvedInputs,
    buildNewSessionAuthoringDraftFromPersistedDraft,
    buildNewSessionAuthoringDraftFromTempData,
    buildPersistedNewSessionDraftFromAuthoringDraft,
    buildSpawnSessionOptionsFromAuthoringDraft,
    buildNewSessionTempDataFromAuthoringDraft,
} from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';

describe('sessionAuthoringDraftAdapters', () => {
    it('builds a new-session authoring draft and launch payload from the shared adapter layer', () => {
        const draft = buildNewSessionAuthoringDraft({
            directory: '/tmp/project',
            checkoutCreationDraft: {
                kind: 'git_worktree',
                displayName: 'feature/auth',
                baseRef: 'main',
            },
            prompt: 'Run the nightly maintenance checklist',
            displayText: 'Run the nightly maintenance checklist',
            agentId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            environmentVariables: { FOO: 'bar' },
            resumeSessionId: 'resume-1',
            permissionMode: 'acceptEdits',
            permissionModeUpdatedAt: 123,
            modelId: 'gpt-5',
            modelUpdatedAt: 456,
            mcpSelection: {
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['portable'],
                forceExcludeServerIds: ['disabled'],
            },
            connectedServices: { github: { installationId: '123' } },
            connectedServicesUpdatedAt: 321,
            terminal: { mode: 'integrated' },
            experimentalCodexAcp: true,
            codexBackendMode: 'appServer',
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 789,
                overrides: {
                    speed: { updatedAt: 789, value: 'fast' },
                },
            },
        });

        expect(draft).toEqual(expect.objectContaining({
            targetType: 'new_session',
            directory: '/tmp/project',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            permissionMode: 'acceptEdits',
            modelId: 'gpt-5',
            acpSessionModeId: 'plan',
            codexBackendMode: 'appServer',
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 789,
                overrides: {
                    speed: { updatedAt: 789, value: 'fast' },
                },
            },
        }));

        const spawnOptions = buildSpawnSessionOptionsFromAuthoringDraft({
            draft,
            machineId: 'machine-1',
            serverId: 'server-a',
            approvedNewDirectoryCreation: true,
            agentModeUpdatedAt: 123,
        });

        expect(spawnOptions).toEqual(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            directory: '/tmp/project',
            approvedNewDirectoryCreation: true,
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            environmentVariables: { FOO: 'bar' },
            resume: 'resume-1',
            permissionMode: 'acceptEdits',
            permissionModeUpdatedAt: 123,
            agentModeId: 'plan',
            agentModeUpdatedAt: 123,
            modelId: 'gpt-5',
            modelUpdatedAt: 456,
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 789,
                overrides: {
                    speed: { updatedAt: 789, value: 'fast' },
                },
            },
            mcpSelection: {
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['portable'],
                forceExcludeServerIds: ['disabled'],
            },
            connectedServices: { github: { installationId: '123' } },
            connectedServicesUpdatedAt: 321,
            terminal: { mode: 'integrated' },
            codexBackendMode: 'appServer',
        }));
        expect(spawnOptions).not.toHaveProperty('workspaceId');
        expect(spawnOptions).not.toHaveProperty('workspaceLocationId');
        expect(spawnOptions).not.toHaveProperty('workspaceCheckoutId');
    });

    it('omits legacy spawn token passthrough from authoring draft spawn options', () => {
        const spawnOptions = buildSpawnSessionOptionsFromAuthoringDraft({
            draft: {
                targetType: 'new_session',
                directory: '/tmp/project',
                checkoutCreationDraft: null,
                prompt: 'Prompt',
                displayText: 'Prompt',
                agentId: 'claude',
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                transcriptStorage: 'persisted',
                profileId: '',
                environmentVariables: null,
                resumeSessionId: null,
                permissionMode: null,
                permissionModeUpdatedAt: null,
                modelId: null,
                modelUpdatedAt: null,
                mcpSelection: null,
                connectedServices: null,
                terminal: null,
                experimentalCodexAcp: null,
                codexBackendMode: null,
                acpSessionModeId: null,
                sessionConfigOptionOverrides: null,
                existingSessionId: null,
                sessionEncryptionMode: null,
                sessionEncryptionKeyBase64: null,
                sessionEncryptionVariant: null,
                automation: null,
            },
            machineId: 'machine-1',
            token: 'legacy-spawn-token',
        } as any);

        expect(spawnOptions).not.toHaveProperty('token');
        expect(spawnOptions).not.toHaveProperty('profileId');
    });

    it('preserves ACP session mode when building temp new-session data from the shared draft', () => {
        const tempData = buildNewSessionTempDataFromAuthoringDraft({
            draft: {
                targetType: 'new_session',
                directory: '/tmp/project',
                checkoutCreationDraft: null,
                prompt: 'Run the review',
                displayText: 'Run the review',
                agentId: 'codex',
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                transcriptStorage: 'persisted',
                profileId: null,
                environmentVariables: null,
                resumeSessionId: null,
                permissionMode: 'acceptEdits',
                permissionModeUpdatedAt: 123,
                modelId: 'gpt-5',
                modelUpdatedAt: 456,
                mcpSelection: null,
                connectedServices: null,
                terminal: null,
                experimentalCodexAcp: null,
                acpSessionModeId: 'plan',
                existingSessionId: null,
                sessionEncryptionMode: null,
                sessionEncryptionKeyBase64: null,
                sessionEncryptionVariant: null,
                automation: {
                    enabled: true,
                    name: 'Nightly',
                    description: '',
                    scheduleKind: 'interval',
                    everyMinutes: 15,
                    cronExpr: '0 * * * *',
                    timezone: null,
                },
            },
            machineId: 'machine-1',
        });

        expect(tempData.acpSessionModeId).toBe('plan');
        expect(tempData.automationDraft).toEqual({
            enabled: true,
            name: 'Nightly',
            description: '',
            scheduleKind: 'interval',
            everyMinutes: 15,
            cronExpr: '0 * * * *',
            timezone: null,
        });
    });

    it('builds a new-session authoring draft from resolved inputs', () => {
        const draft = buildNewSessionAuthoringDraftFromResolvedInputs({
            directory: '/tmp/project',
            checkoutCreationDraft: {
                kind: 'git_worktree',
                displayName: 'feature/auth',
                baseRef: 'main',
            },
            prompt: 'Review the queued invoices',
            agentId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            environmentVariables: { OPENAI_API_KEY: 'secret' },
            resumeSessionId: 'resume-1',
            permissionMode: 'safe-yolo',
            permissionModeUpdatedAt: 123,
            modelId: 'gpt-5',
            modelUpdatedAt: 456,
            mcpSelection: {
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['portable'],
                forceExcludeServerIds: ['disabled'],
            },
            connectedServices: { v: 1, bindingsByServiceId: { github: { source: 'connected' } } },
            terminal: { mode: 'tmux', tmux: { sessionName: 'nightly' } },
            codexBackendMode: 'appServer',
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 789,
                overrides: {
                    reasoning: { updatedAt: 789, value: 'high' },
                },
            },
            automation: {
                enabled: true,
                name: 'Nightly summary',
                description: 'Summarize the nightly state',
                scheduleKind: 'interval',
                everyMinutes: 120,
                cronExpr: '0 * * * *',
                timezone: 'Europe/Zurich',
            },
        });

        expect(draft).toEqual(expect.objectContaining({
            targetType: 'new_session',
            directory: '/tmp/project',
            checkoutCreationDraft: {
                kind: 'git_worktree',
                displayName: 'feature/auth',
                baseRef: 'main',
            },
            prompt: 'Review the queued invoices',
            displayText: 'Review the queued invoices',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            environmentVariables: { OPENAI_API_KEY: 'secret' },
            resumeSessionId: 'resume-1',
            permissionMode: 'safe-yolo',
            permissionModeUpdatedAt: 123,
            modelId: 'gpt-5',
            modelUpdatedAt: 456,
            mcpSelection: {
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['portable'],
                forceExcludeServerIds: ['disabled'],
            },
            connectedServices: { v: 1, bindingsByServiceId: { github: { source: 'connected' } } },
            terminal: { mode: 'tmux', tmux: { sessionName: 'nightly' } },
            codexBackendMode: 'appServer',
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 789,
                overrides: {
                    reasoning: { updatedAt: 789, value: 'high' },
                },
            },
            automation: {
                enabled: true,
                name: 'Nightly summary',
                description: 'Summarize the nightly state',
                scheduleKind: 'interval',
                everyMinutes: 120,
                cronExpr: '0 * * * *',
                timezone: 'Europe/Zurich',
            },
        }));
    });

    it('builds a live new-session authoring draft without trimming or duplicating missing display text', () => {
        const prompt = `  ${'x'.repeat(256)}  `;

        const draft = buildLiveNewSessionAuthoringDraftFromResolvedInputs({
            directory: '/tmp/project',
            prompt,
            connectedServices: null,
        });

        expect(draft.prompt).toBe(prompt);
        expect(draft.displayText).toBe('');
    });

    it('persists a live new-session draft with trimmed prompt input when display text is omitted', () => {
        const prompt = '  <html_like attr="value">large prompt body</html_like>  ';

        const liveDraft = buildLiveNewSessionAuthoringDraftFromResolvedInputs({
            directory: '/tmp/project',
            prompt,
            connectedServices: null,
        });

        const persistedDraft = buildPersistedNewSessionDraftFromAuthoringDraft({
            draft: liveDraft,
            machineId: null,
            selectedSecretId: null,
            selectedSecretIdByProfileIdByEnvVarName: null,
            sessionOnlySecretValueEncByProfileIdByEnvVarName: null,
            agentNewSessionOptionStateByAgentId: null,
            updatedAt: 123,
        });

        expect(liveDraft.prompt).toBe(prompt);
        expect(liveDraft.displayText).toBe('');
        expect(persistedDraft.input).toBe('<html_like attr="value">large prompt body</html_like>');
    });

    it('persists an explicit current-path checkout selection as null while leaving an unset selection absent', () => {
        const liveDraft = buildLiveNewSessionAuthoringDraftFromResolvedInputs({
            directory: '/tmp/project',
            prompt: '',
            connectedServices: null,
        });
        const baseParams = {
            draft: liveDraft,
            machineId: null,
            selectedSecretId: null,
            selectedSecretIdByProfileIdByEnvVarName: null,
            sessionOnlySecretValueEncByProfileIdByEnvVarName: null,
            agentNewSessionOptionStateByAgentId: null,
            updatedAt: 123,
        };

        expect(buildPersistedNewSessionDraftFromAuthoringDraft(baseParams)).not.toHaveProperty('checkoutCreationDraft');
        expect(buildPersistedNewSessionDraftFromAuthoringDraft({
            ...baseParams,
            checkoutSelectionExplicit: true,
        })).toHaveProperty('checkoutCreationDraft', null);
    });

    it('builds a persisted new-session draft from the shared authoring draft', () => {
        const draft = buildNewSessionAuthoringDraft({
            directory: '/tmp/project',
            checkoutCreationDraft: {
                kind: 'git_worktree',
                displayName: 'feature/auth',
                baseRef: 'main',
            },
            prompt: 'Review the queued invoices',
            displayText: 'Review the queued invoices',
            agentId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            environmentVariables: null,
            resumeSessionId: 'resume-1',
            permissionMode: 'safe-yolo',
            permissionModeUpdatedAt: 123,
            modelId: 'gpt-5',
            modelUpdatedAt: 456,
            mcpSelection: {
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['portable'],
                forceExcludeServerIds: ['disabled'],
            },
            connectedServices: { v: 1, bindingsByServiceId: { github: { source: 'connected' } } },
            terminal: { mode: 'tmux', tmux: { sessionName: 'nightly' } },
            experimentalCodexAcp: null,
            codexBackendMode: 'appServer',
            acpSessionModeId: 'plan',
            automation: {
                enabled: true,
                name: 'Nightly summary',
                description: 'Summarize the nightly state',
                scheduleKind: 'interval',
                everyMinutes: 120,
                cronExpr: '0 * * * *',
                timezone: 'Europe/Zurich',
            },
        });

        const persistedDraft = buildPersistedNewSessionDraftFromAuthoringDraft({
            draft,
            machineId: 'machine-1',
            targetServerId: 'server-b',
            selectedSecretId: 'secret-1',
            selectedSecretIdByProfileIdByEnvVarName: {
                'profile-1': {
                    OPENAI_API_KEY: 'secret-1',
                },
            },
            sessionOnlySecretValueEncByProfileIdByEnvVarName: {
                'profile-1': {
                    GITHUB_TOKEN: { _isSecretValue: true, value: 'enc::token' },
                },
            },
            agentNewSessionOptionStateByAgentId: {
                codex: {
                    experimentalCodexAcp: true,
                },
            },
            updatedAt: 987,
        });

        expect(persistedDraft).toEqual({
            input: 'Review the queued invoices',
            selectedMachineId: 'machine-1',
            selectedPath: '/tmp/project',
            targetServerId: 'server-b',
            checkoutCreationDraft: {
                kind: 'git_worktree',
                displayName: 'feature/auth',
                baseRef: 'main',
            },
            selectedProfileId: 'profile-1',
            selectedSecretId: 'secret-1',
            selectedSecretIdByProfileIdByEnvVarName: {
                'profile-1': {
                    OPENAI_API_KEY: 'secret-1',
                },
            },
            sessionOnlySecretValueEncByProfileIdByEnvVarName: {
                'profile-1': {
                    GITHUB_TOKEN: { _isSecretValue: true, value: 'enc::token' },
                },
            },
            agentType: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            permissionMode: 'safe-yolo',
            modelMode: 'gpt-5',
            acpSessionModeId: 'plan',
            codexBackendMode: 'appServer',
            mcpSelection: {
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['portable'],
                forceExcludeServerIds: ['disabled'],
            },
            resumeSessionId: 'resume-1',
            agentNewSessionOptionStateByAgentId: {
                codex: {
                    experimentalCodexAcp: true,
                },
            },
            automationDraft: {
                enabled: true,
                name: 'Nightly summary',
                description: 'Summarize the nightly state',
                scheduleKind: 'interval',
                everyMinutes: 120,
                cronExpr: '0 * * * *',
                timezone: 'Europe/Zurich',
            },
            updatedAt: 987,
        });
    });

    it('hydrates temp new-session data into the shared authoring draft including automation and connected services', () => {
        const sourceDraft = buildNewSessionAuthoringDraft({
            directory: '/tmp/project',
            checkoutCreationDraft: {
                kind: 'git_worktree',
                displayName: 'feature/auth',
                baseRef: 'main',
            },
            prompt: 'Review the queued invoices',
            displayText: 'Review the queued invoices',
            agentId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            environmentVariables: null,
            resumeSessionId: 'resume-1',
            permissionMode: 'safe-yolo',
            permissionModeUpdatedAt: 123,
            modelId: 'gpt-5',
            modelUpdatedAt: 456,
            mcpSelection: null,
            connectedServices: { v: 1, bindingsByServiceId: { github: { source: 'connected' } } },
            terminal: null,
            experimentalCodexAcp: null,
            codexBackendMode: 'appServer',
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 789,
                overrides: {
                    speed: { updatedAt: 789, value: 'fast' },
                },
            },
            automation: {
                enabled: true,
                name: 'Nightly summary',
                description: 'Summarize the nightly state',
                scheduleKind: 'interval',
                everyMinutes: 120,
                cronExpr: '0 * * * *',
                timezone: 'Europe/Zurich',
            },
        });

        const tempData = buildNewSessionTempDataFromAuthoringDraft({
            draft: sourceDraft,
            machineId: 'machine-1',
        });

        expect(tempData.directory).toBe('/tmp/project');
        expect(tempData.path).toBeUndefined();
        expect(buildNewSessionAuthoringDraftFromTempData(tempData)).toEqual(expect.objectContaining({
            directory: '/tmp/project',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            resumeSessionId: 'resume-1',
            permissionMode: 'safe-yolo',
            modelId: 'gpt-5',
            codexBackendMode: 'appServer',
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 789,
                overrides: {
                    speed: { updatedAt: 789, value: 'fast' },
                },
            },
            connectedServices: { v: 1, bindingsByServiceId: { github: { source: 'connected' } } },
            automation: {
                enabled: true,
                name: 'Nightly summary',
                description: 'Summarize the nightly state',
                scheduleKind: 'interval',
                everyMinutes: 120,
                cronExpr: '0 * * * *',
                timezone: 'Europe/Zurich',
            },
        }));
    });

    it('hydrates a persisted new-session draft into the shared authoring draft including automation and connected services', () => {
        const sourceDraft = buildNewSessionAuthoringDraft({
            directory: '/tmp/project',
            checkoutCreationDraft: {
                kind: 'git_worktree',
                displayName: 'feature/auth',
                baseRef: 'main',
            },
            prompt: 'Review the queued invoices',
            displayText: 'Review the queued invoices',
            agentId: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            environmentVariables: null,
            resumeSessionId: 'resume-1',
            permissionMode: 'safe-yolo',
            permissionModeUpdatedAt: 123,
            modelId: 'gpt-5',
            modelUpdatedAt: 456,
            mcpSelection: null,
            connectedServices: { v: 1, bindingsByServiceId: { github: { source: 'connected' } } },
            terminal: null,
            experimentalCodexAcp: null,
            codexBackendMode: 'appServer',
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 789,
                overrides: {
                    speed: { updatedAt: 789, value: 'fast' },
                },
            },
            automation: {
                enabled: true,
                name: 'Nightly summary',
                description: 'Summarize the nightly state',
                scheduleKind: 'interval',
                everyMinutes: 120,
                cronExpr: '0 * * * *',
                timezone: 'Europe/Zurich',
            },
        });

        const persistedDraft = buildPersistedNewSessionDraftFromAuthoringDraft({
            draft: sourceDraft,
            machineId: 'machine-1',
            selectedSecretId: 'secret-1',
            selectedSecretIdByProfileIdByEnvVarName: null,
            sessionOnlySecretValueEncByProfileIdByEnvVarName: null,
            agentNewSessionOptionStateByAgentId: {
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: {
                    connectedServices: { v: 1, bindingsByServiceId: { github: { source: 'connected' } } },
                },
            },
            updatedAt: 987,
        });

        expect(buildNewSessionAuthoringDraftFromPersistedDraft(persistedDraft)).toEqual(expect.objectContaining({
            directory: '/tmp/project',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            profileId: 'profile-1',
            resumeSessionId: 'resume-1',
            permissionMode: 'safe-yolo',
            modelId: 'gpt-5',
            codexBackendMode: 'appServer',
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                v: 1,
                updatedAt: 789,
                overrides: {
                    speed: { updatedAt: 789, value: 'fast' },
                },
            },
            connectedServices: { v: 1, bindingsByServiceId: { github: { source: 'connected' } } },
            automation: {
                enabled: true,
                name: 'Nightly summary',
                description: 'Summarize the nightly state',
                scheduleKind: 'interval',
                everyMinutes: 120,
                cronExpr: '0 * * * *',
                timezone: 'Europe/Zurich',
            },
        }));
    });

});
