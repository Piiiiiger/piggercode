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
    'promptLibrary.supportingFilePathPlaceholder',
    'files.sourceControlOperations.update.remotes.namePlaceholder',
    'settingsSession.handoff.includeIgnoredMode.globsPlaceholder',
    'connectedServices.detail.prompts.accessTokenPlaceholder',
    'connectedServices.serviceNames.github',
    // Product name, shared across locales.
    'deps.installable.difftastic.title',
    'newSession.githubCliBanner.title',
    'files.markdown',
    'settingsSession.transcript.messageActions.template.placeholder',
    // The product name of Happier's own command line (R13 (e) Updates rows).
    'updates.happierCliTitle',
    // The names of the agents' command lines.
    'profiles.aiBackend.claudeSubtitle',
    'profiles.aiBackend.codexSubtitle',
    'profiles.aiBackend.agySubtitle',
    // The relay is called Relay in every language.
    'connectionStatus.labels.server',
    'settingsAccount.server',
    'runs.serverTitle',
    // The name of Codex's own interface.
    'settingsProviders.plugins.codex.fields.codexBackendMode.options.appServer.title',
    // Literal terminal multiplexer executable names.
    'settingsProviders.plugins.claude.fields.claudeUnifiedTerminalHost.options.tmux.title',
    'settingsProviders.plugins.claude.fields.claudeUnifiedTerminalHost.options.zellij.title',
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

const FUNCTION_SAMPLE_ARGS_BY_KEY = new Map<string, unknown[]>([
    ['transcript.selection.selectedCount', [{ count: 1 }, { count: 2 }]],
    ['transcript.selection.copyA11y', [{ count: 1 }, { count: 2 }]],
    ['transcript.selection.sendA11y', [{ count: 1 }, { count: 2 }]],
    ['connectedServices.detail.groups.memberQuotaExhaustedUntil', [{ time: '12:00' }]],
    ['connectedServices.detail.groups.memberRateLimitedUntil', [{ time: '12:00' }]],
    ['connectedServices.detail.groups.memberCapacityLimitedUntil', [{ time: '12:00' }]],
    ['connectedServices.detail.groups.memberAuthInvalidUntil', [{ time: '12:00' }]],
    ['connectedServices.detail.groups.memberPlanUnavailableUntil', [{ time: '12:00' }]],
    ['connectedServices.detail.groups.memberValidationBlockedUntil', [{ time: '12:00' }]],
    ['memorySearchSettings.indexContents.subtitle', [{ sessions: 2, lightShards: 3, deepChunks: 4 }]],
    ['memorySearchSettings.queue.subtitle', [{ selected: 1, queued: 2, indexing: 3, indexed: 4, empty: 5, failed: 6, waiting: 7 }]],
    ['memorySearchSettings.queue.workerPhase', [{ phase: 'backfill' }]],
    ['memorySearchSettings.lastRun.subtitle', [{ considered: 2, processed: 3, semanticRows: 4, failures: 5 }]],
]);

const IGNORED_IDENTICAL_STRING_KEYS = new Set([
    'settingsSession.transcript.messageActions.template.placeholder',
]);
const STRING_KEYS_REQUIRING_LOCALIZATION = new Set([
    'transcript.selection.sendTo.searchPlaceholder',
    'transcript.selection.sendTo.addNotePlaceholder',
]);

type SampledTranslationFunction = (arg: unknown) => unknown;

function evaluateTranslationFunction(fn: SampledTranslationFunction, arg: unknown): string | null {
    const value = fn(arg);
    return typeof value === 'string' ? value : null;
}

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

        const enLeaves = new Map(flattenTranslationLeaves(en).map((leaf) => [leaf.key, leaf]));
        const missingFunctionOutputs = locales.flatMap((locale) => {
            const localeLeaves = new Map(flattenTranslationLeaves(locale.root).map((leaf) => [leaf.key, leaf]));
            return Array.from(FUNCTION_SAMPLE_ARGS_BY_KEY.keys()).flatMap((key) => {
                const enLeaf = enLeaves.get(key);
                if (enLeaf?.kind !== 'function') return [];
                const localeLeaf = localeLeaves.get(key);
                if (localeLeaf?.kind === 'function') return [];
                return [{
                    locale: locale.code,
                    key,
                    actualKind: localeLeaf?.kind ?? 'missing',
                }];
            });
        });

        if (missingFunctionOutputs.length > 0) {
            const sample = missingFunctionOutputs
                .slice(0, 40)
                .map((entry) => `${entry.locale}: ${entry.key} (${entry.actualKind})`)
                .join('\n');
            throw new Error(
                [
                    `Found ${missingFunctionOutputs.length} missing sampled translation function keys.`,
                    'Add locale functions for these guarded keys so runtime fallback does not return English.',
                    '',
                    'Sample:',
                    sample,
                ].join('\n')
            );
        }

        const untranslatedFunctionOutputs = locales.flatMap((locale) => {
            const localeLeaves = new Map(flattenTranslationLeaves(locale.root).map((leaf) => [leaf.key, leaf]));
            return Array.from(FUNCTION_SAMPLE_ARGS_BY_KEY.entries()).flatMap(([key, sampleArgs]) => {
                const enLeaf = enLeaves.get(key);
                const localeLeaf = localeLeaves.get(key);
                if (enLeaf?.kind !== 'function' || localeLeaf?.kind !== 'function') return [];

                return sampleArgs.flatMap((sampleArg, sampleIndex) => {
                    const enValue = evaluateTranslationFunction(enLeaf.value as SampledTranslationFunction, sampleArg);
                    const localeValue = evaluateTranslationFunction(localeLeaf.value as SampledTranslationFunction, sampleArg);
                    if (!enValue || !localeValue || localeValue !== enValue) return [];
                    return [{
                        locale: locale.code,
                        key,
                        sampleIndex,
                        value: localeValue,
                    }];
                });
            });
        });

        if (untranslatedFunctionOutputs.length > 0) {
            const sample = untranslatedFunctionOutputs
                .slice(0, 40)
                .map((entry) => `${entry.locale}: ${entry.key}[${entry.sampleIndex}] = ${JSON.stringify(entry.value)}`)
                .join('\n');
            throw new Error(
                [
                    `Found ${untranslatedFunctionOutputs.length} untranslated function outputs identical to English.`,
                    'Translate these function-returned strings in sources/text/translations/.',
                    '',
                    'Sample:',
                    sample,
                ].join('\n')
            );
        }

        const enStringLeaves = new Map(
            flattenTranslationLeaves(en)
                .filter((leaf) => leaf.kind === 'string')
                .map((leaf) => [leaf.key, leaf.value])
        );
        const identicalStringValues = locales.flatMap((locale) => {
            return flattenTranslationLeaves(locale.root).flatMap((leaf) => {
                if (leaf.kind !== 'string') return [];
                if (IGNORED_IDENTICAL_STRING_KEYS.has(leaf.key)) return [];
                if (!STRING_KEYS_REQUIRING_LOCALIZATION.has(leaf.key)) return [];
                const enValue = enStringLeaves.get(leaf.key);
                if (!enValue || leaf.value !== enValue) return [];
                return [{ locale: locale.code, key: leaf.key, value: leaf.value }];
            });
        });

        if (identicalStringValues.length > 0) {
            const sample = identicalStringValues
                .slice(0, 40)
                .map((entry) => `${entry.locale}: ${entry.key} = ${JSON.stringify(entry.value)}`)
                .join('\n');
            throw new Error(
                [
                    `Found ${identicalStringValues.length} string values identical to English.`,
                    'Translate the values or add a narrow intentional fallback allowlist entry.',
                    '',
                    'Sample:',
                    sample,
                ].join('\n')
            );
        }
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
