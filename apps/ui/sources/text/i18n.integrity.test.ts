import { describe, expect, it } from 'vitest';

import { en } from './translations/en';
import { zhHans } from './translations/zh-Hans';

import {
    auditTranslations,
    flattenTranslationLeaves,
} from '../../tools/i18n/translationAudit';

const IGNORED_UNTRANSLATED_KEYS = new Set([
    // Operating system names, shared across locales.
    'settingsAttachments.sharedFolder.mountGuide.platformLinux',
    'settingsAttachments.sharedFolder.mountGuide.platformMacos',
    'files.sourceControlOperations.update.remotes.namePlaceholder',
    'connectedServices.detail.prompts.accessTokenPlaceholder',
    'connectedServices.serviceNames.github',
    'connectedServices.thirdParty.providers.deepseek',
    // Product name, shared across locales.
    'deps.installable.difftastic.title',
    'newSession.githubCliBanner.title',
    'files.markdown',
    // The product name of Happier's own command line (R13 (e) Updates rows).
    'updates.happierCliTitle',
    // The names of the agents' command lines.
    'profiles.aiBackend.claudeSubtitle',
    'profiles.aiBackend.codexSubtitle',
    'profiles.aiBackend.agySubtitle',
    // The relay is called Relay in every language.
    'connectionStatus.labels.server',
    // The name of Codex's own interface.
    'settingsProviders.plugins.codex.fields.codexBackendMode.options.appServer.title',
    'settingsKeyboard.setShortcutPromptPlaceholder',
    'settingsAppearance.themeProfiles.previewCode',
    // Commands, which are typed the same in every language.
    'connect.unsupported.command',
    'sessionInfo.resumeCommand',
]);
/** The names of the themes. */
const IGNORED_UNTRANSLATED_KEY_PREFIXES = [
    'settingsAppearance.themeProfiles.pairs.',
    'settingsAppearance.themeProfiles.presets.',
];
// This test is a drift-stopper: it fails if we introduce any *new* untranslated English strings outside
// of explicitly allowlisted scopes in `apps/ui/tools/i18n/translationAudit.ts`.
const MAX_UNTRANSLATED_STRINGS = 0;

describe('i18n integrity', () => {
    it('does not increase the number of untranslated English strings', () => {
        const locales = [
            { code: 'zh-Hans', root: zhHans },
        ];
        const report = auditTranslations({
            en,
            locales,
        });

        const allUntranslated = Object.entries(report)
            .flatMap(([locale, r]) => r.untranslatedStrings.map((u) => ({ ...u, locale })));
        const untranslated = allUntranslated
            .filter((entry) => {
                if (IGNORED_UNTRANSLATED_KEYS.has(entry.key)) return false;
                return !IGNORED_UNTRANSLATED_KEY_PREFIXES.some((prefix) => entry.key.startsWith(prefix));
            });

        if (untranslated.length > MAX_UNTRANSLATED_STRINGS) {
            const sample = untranslated
                .slice(0, 40)
                .map((u) => `${u.locale}: ${u.key} = ${JSON.stringify(u.value)}`)
                .join('\n');
            throw new Error(
                [
                    `Found ${untranslated.length} untranslated strings identical to English.`,
                    `Expected ${MAX_UNTRANSLATED_STRINGS}; translate strings or add explicit allowlist entries for intentional fallbacks.`,
                    'Translate these strings in the locale files under sources/text/translations/.',
                    '',
                    'Sample:',
                    sample,
                ].join('\n')
            );
        }

        expect(untranslated.length).toBeLessThanOrEqual(MAX_UNTRANSLATED_STRINGS);
    });

    it('leaves no text with placeholders in English', () => {
        const english = new Map(flattenTranslationLeaves(en).map((leaf) => [leaf.key, leaf]));
        const left = flattenTranslationLeaves(zhHans).filter((leaf) => {
            const source = english.get(leaf.key);
            if (leaf.kind !== 'function' || source?.kind !== 'function' || IGNORED_UNTRANSLATED_KEYS.has(leaf.key)) return false;
            // What is written around the values; HTTP and MCP are the same in every language.
            const written = (String(leaf.value).match(/`[^`]*`|'[^']*'|"[^"]*"/g) ?? []).join('\n').replace(/\$\{[^}]*\}/g, ' ');
            return String(leaf.value) === String(source.value) && /[a-z]{2,}/.test(written);
        });
        expect(left.map(({ key }) => key)).toEqual([]);
    });
});
