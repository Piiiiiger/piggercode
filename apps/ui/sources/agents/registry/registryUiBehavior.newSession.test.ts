import { describe, expect, it } from 'vitest';
import { INSTALLABLE_KEYS } from '@piggercode/protocol/installables';

import { settingsDefaults } from '@/sync/domains/settings/settings';

import { buildSpawnSessionExtrasFromUiState, getNewSessionInstallableDepKeys } from './registryUiBehavior';

describe('getNewSessionInstallableDepKeys', () => {
    it('installs codex-acp in the background only when Codex runs connect through it', () => {
        expect(getNewSessionInstallableDepKeys('codex', { ...settingsDefaults, codexBackendMode: 'acp' }))
            .toEqual([INSTALLABLE_KEYS.CODEX_ACP]);
        expect(getNewSessionInstallableDepKeys('codex', { ...settingsDefaults, codexBackendMode: 'mcp' })).toEqual([]);
        expect(getNewSessionInstallableDepKeys('claude', { ...settingsDefaults, codexBackendMode: 'acp' })).toEqual([]);
    });
});

describe('buildSpawnSessionExtrasFromUiState', () => {
    it.each(['appServer', 'acp', 'mcp'] as const)('sends the connection %s along with a Codex session only', (codexBackendMode) => {
        const settings = { ...settingsDefaults, codexBackendMode };

        expect(buildSpawnSessionExtrasFromUiState('codex', settings)).toEqual({ codexBackendMode });
        expect(buildSpawnSessionExtrasFromUiState('claude', settings)).toEqual({});
    });
});
