import { describe, expect, it } from 'vitest';

import { ActionsSettingsV1Schema, DEFAULT_ACTIONS_SETTINGS_V1 } from '@piggercode/protocol';

import { setPreferredLanguageFromSettings, t } from '@/text';

const ALL_AVAILABLE = {
    memorySearchEnabled: true,
    voiceEnabled: true,
    sessionHandoffEnabled: true,
    mcpServersEnabled: true,
};

describe('buildActionSettingsEntries', () => {
    it('names and finds the actions in the language of the app', async () => {
        const { buildActionSettingsEntries } = await import('./buildActionSettingsEntries');
        setPreferredLanguageFromSettings('zh-Hans');
        try {
            const build = (query: string) => buildActionSettingsEntries({
                query, settings: DEFAULT_ACTIONS_SETTINGS_V1, availability: ALL_AVAILABLE, translate: t,
            });
            expect(build('').find((entry) => entry.actionId === 'session.archive')).toMatchObject({
                title: t('settingsActions.list.session_archive.title'),
                description: t('settingsActions.list.session_archive.description'),
            });
            expect(build(t('settingsActions.list.session_archive.title')).map((entry) => entry.actionId)).toContain('session.archive');
            // The id stays findable in every language.
            expect(build('session.archive').map((entry) => entry.actionId)).toContain('session.archive');
        } finally {
            setPreferredLanguageFromSettings(null);
        }
    });

    it('says which places are on and which are off', async () => {
        const { buildActionSettingsEntries } = await import('./buildActionSettingsEntries');
        const [review] = buildActionSettingsEntries({
            query: 'review.start',
            settings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'review.start': { disabledSurfaces: ['mcp'] } } }),
            availability: ALL_AVAILABLE,
        });
        expect(review!.targets.find((target) => target.id === 'cli')?.state).toBe('on');
        expect(review!.targets.find((target) => target.id === 'mcp')?.state).toBe('off');
    });

    it('lists and finds only what can be set', async () => {
        const { buildActionSettingsEntries } = await import('./buildActionSettingsEntries');
        const build = (query: string) => buildActionSettingsEntries({
            query, settings: DEFAULT_ACTIONS_SETTINGS_V1, availability: ALL_AVAILABLE, translate: t,
        });
        setPreferredLanguageFromSettings('zh-Hans');
        try {
            expect(build('').every((entry) => entry.targets.length > 0)).toBe(true);
            expect(build('斜杠命令')).toEqual([]);
            // An action that can be used nowhere where a setting counts.
            expect(build('').map((entry) => entry.actionId)).not.toContain('prompt_registry.install');
        } finally {
            setPreferredLanguageFromSettings(null);
        }
    });
});
