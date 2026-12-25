import type { ThemeProfileV1 } from './themeProfileTypes';
import { VS_CODE_THEME_IMPORT_ADAPTER } from './themeProfileExternalThemeImportVsCode';
import type { TranslationKeyNoParams } from '@/text';

export type ThemeProfileExternalImportOptions = Readonly<{
    now: string;
    existingProfileIds?: ReadonlySet<string>;
    generateId?: () => string;
}>;

export type ThemeProfileExternalImportAdapter = Readonly<{
    id: string;
    labelKey: TranslationKeyNoParams;
    detect: (value: unknown) => number;
    parse: (value: Record<string, unknown>, options: ThemeProfileExternalImportOptions) => ThemeProfileV1 | null;
}>;

export type ThemeProfileImportFormatSummary = Readonly<{
    id: string;
    labelKey: TranslationKeyNoParams;
}>;

const THEME_PROFILE_EXTERNAL_IMPORT_ADAPTERS: readonly ThemeProfileExternalImportAdapter[] = [
    VS_CODE_THEME_IMPORT_ADAPTER,
];

const isRecord = (value: unknown): value is Record<string, unknown> => (
    typeof value === 'object' && value !== null && !Array.isArray(value)
);

const resolveBestExternalThemeImportAdapter = (value: unknown): ThemeProfileExternalImportAdapter | null => {
    let bestAdapter: ThemeProfileExternalImportAdapter | null = null;
    let bestScore = 0;

    for (const adapter of THEME_PROFILE_EXTERNAL_IMPORT_ADAPTERS) {
        const score = adapter.detect(value);
        if (score > bestScore) {
            bestAdapter = adapter;
            bestScore = score;
        }
    }

    return bestAdapter;
};

export const getSupportedThemeProfileImportFormats = (): readonly ThemeProfileImportFormatSummary[] => [
    {
        id: 'happier-theme-profile-json',
        labelKey: 'settingsAppearance.themeProfiles.importFormats.happier',
    },
    ...THEME_PROFILE_EXTERNAL_IMPORT_ADAPTERS.map((adapter) => ({
        id: adapter.id,
        labelKey: adapter.labelKey,
    })),
];

export const resolveExternalThemeProfileImportProfile = (
    value: unknown,
    options: ThemeProfileExternalImportOptions,
): ThemeProfileV1 | null => {
    const adapter = resolveBestExternalThemeImportAdapter(value);
    if (!adapter || !isRecord(value)) return null;
    return adapter.parse(value, options);
};
