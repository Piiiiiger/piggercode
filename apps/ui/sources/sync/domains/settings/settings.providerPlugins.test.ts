import { describe, expect, it } from 'vitest';

import { settingsParse } from '@/sync/domains/settings/settings';

describe('settingsParse provider plugin defaults', () => {
    it('includes Claude provider defaults when no settings are persisted', () => {
        const settings = settingsParse({});

        expect((settings as any).claudeDynamicModelProbeEnabled).toBe(true);
        expect((settings as any).claudeRemoteSettingSources).toBe('user_project');
        expect((settings as any).claudeRemoteSettingSourcesV2).toEqual(['user', 'project', 'local']);
        expect((settings as any).claudeCodeIncludeInNativeHistory).toBe(false);
        expect((settings as any).codexBackendMode).toBe('appServer');
        expect((settings as any).backendCliSourcePreferenceById).toEqual({});
    });

    it('falls back to the default for an invalid provider setting', () => {
        const settings = settingsParse({
            claudeRemoteSettingSourcesV2: ['everything'],
        } as any);

        expect((settings as any).claudeRemoteSettingSourcesV2).toEqual(['user', 'project', 'local']);
    });

    it('preserves legacy Codex backend mode when migrating settings from schema v5', () => {
        const settings = settingsParse({
            schemaVersion: 5,
            codexBackendMode: 'mcp',
        } as any);

        expect((settings as any).schemaVersion).toBe(8);
        expect((settings as any).codexBackendMode).toBe('mcp');
    });

    it('keeps a stored provider setting that this version no longer has', () => {
        const settings = settingsParse({
            claudeRemoteAgentSdkEnabled: false,
        } as any);

        expect((settings as any).claudeRemoteAgentSdkEnabled).toBe(false);
    });

    it('respects the Claude dynamic model discovery opt-out', () => {
        const settings = settingsParse({
            claudeDynamicModelProbeEnabled: false,
        } as any);

        expect((settings as any).claudeDynamicModelProbeEnabled).toBe(false);
    });

    it('preserves valid backend CLI source preferences and drops invalid values', () => {
        const settings = settingsParse({
            backendCliSourcePreferenceById: {
                codex: 'managed-first',
                claude: 'system-first',
                invalid: 'nope',
            },
        } as any);

        expect((settings as any).backendCliSourcePreferenceById).toEqual({
            codex: 'managed-first',
            claude: 'system-first',
        });
    });
});
