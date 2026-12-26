import { z } from 'zod';

import { THEME_PROFILE_ID_PREFIX, THEME_PROFILE_MAX_PROFILES, THEME_PROFILE_SCHEMA_VERSION } from './themeProfileConstants';
import {
    migrateThemeProfileOverrideTokenIds,
    sanitizeThemeProfileOverrides,
    sanitizeThemeProfileName,
    sanitizeThemeProfileOverridesForV1TrustBoundary,
    isRouteSafeThemeProfileId,
    isReservedThemeProfileId,
} from './themeProfileImportExport';
import { themeSkinField } from '../skins/themeSkinId';
import type { BuiltInThemeProfilePresetId, ThemeProfileMode, ThemeProfileSelectionByMode, ThemeProfileV1, ThemeProfilesLocalStateV1 } from './themeProfileTypes';
import { getBuiltInThemeProfileDefinition, isBuiltInThemeProfilePresetId } from './builtInThemeProfiles';
import { inferThemeProfileAssetAppearance, isThemeProfileAssetAppearance } from './themeProfileAssetAppearance';

/** What a device shows that has chosen no theme, or one that is not there (any more). */
export const DEFAULT_THEME_PROFILE_SELECTION_BY_MODE: Readonly<Record<ThemeProfileMode, BuiltInThemeProfilePresetId>> = Object.freeze({
    light: 'terminalLight',
    dark: 'terminalDark',
});

export const DEFAULT_THEME_PROFILES_LOCAL_STATE: ThemeProfilesLocalStateV1 = Object.freeze({
    profiles: [],
    activeProfileIds: DEFAULT_THEME_PROFILE_SELECTION_BY_MODE,
});

type ParseThemeProfilesLocalStateResult = Readonly<{
    state: ThemeProfilesLocalStateV1;
    changed: boolean;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> => (
    typeof value === 'object' && value !== null && !Array.isArray(value)
);

const stableStringify = (value: unknown): string => JSON.stringify(value);

const themeProfileModes = ['light', 'dark'] as const satisfies readonly ThemeProfileMode[];

const isKnownThemeProfileId = (
    value: unknown,
    seenIds: ReadonlySet<string>,
): value is string => (
    typeof value === 'string' && (seenIds.has(value) || isBuiltInThemeProfilePresetId(value))
);

const sanitizeActiveProfileId = (
    value: unknown,
    seenIds: ReadonlySet<string>,
): string | null => (isKnownThemeProfileId(value, seenIds) ? value : null);

const parseThemeProfile = (value: unknown): Readonly<{ profile: ThemeProfileV1; changed: boolean }> | null => {
    if (!isRecord(value)) return null;
    if (value.schemaVersion !== THEME_PROFILE_SCHEMA_VERSION) return null;
    if (typeof value.id !== 'string' || value.id.trim().length === 0) return null;
    if (!isRouteSafeThemeProfileId(value.id.trim())) return null;
    if (isReservedThemeProfileId(value.id.trim())) return null;
    const name = sanitizeThemeProfileName(value.name);
    if (!name) return null;
    if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return null;
    if (!isRecord(value.base) || value.base.light !== 'light' || value.base.dark !== 'dark') return null;
    if (!isRecord(value.overrides)) return null;

    const sanitizedOverrides = sanitizeThemeProfileOverridesForV1TrustBoundary({
        light: value.overrides.light,
        dark: value.overrides.dark,
    });
    if (!sanitizedOverrides) return null;

    const profileWithoutAssetAppearance = {
        schemaVersion: THEME_PROFILE_SCHEMA_VERSION,
        id: value.id.trim(),
        name,
        createdAt: value.createdAt,
        updatedAt: value.updatedAt,
        base: { light: 'light', dark: 'dark' },
        ...themeSkinField(value.skin),
        overrides: sanitizedOverrides,
    } satisfies Omit<ThemeProfileV1, 'assetAppearance'>;

    const profile: ThemeProfileV1 = {
        ...profileWithoutAssetAppearance,
        assetAppearance: isThemeProfileAssetAppearance(value.assetAppearance)
            ? value.assetAppearance
            : inferThemeProfileAssetAppearance(profileWithoutAssetAppearance),
    };

    return {
        profile,
        changed: stableStringify(profile) !== stableStringify(value),
    };
};

const readProfileId = (value: unknown): string | null => (
    isRecord(value) && typeof value.id === 'string' ? value.id.trim() : null
);

/**
 * New ids for saved custom themes whose id is now a built-in theme's. An import keeps the id or the one-word name of its
 * file, so a later version can give a built-in theme an id that a device already uses; without a new id the custom theme
 * would be dropped and its selection would show the built-in theme instead.
 */
const assignFreeIdsToProfilesWithBuiltInIds = (sourceProfiles: readonly unknown[]): ReadonlyMap<string, string> => {
    const takenIds = new Set(sourceProfiles.map(readProfileId));
    const newIds = new Map<string, string>();

    for (const id of sourceProfiles.map(readProfileId)) {
        if (id === null || newIds.has(id) || !isBuiltInThemeProfilePresetId(id)) continue;

        const firstChoice = `${THEME_PROFILE_ID_PREFIX}${id}`;
        let newId = firstChoice;
        for (let number = 2; takenIds.has(newId); number += 1) {
            newId = `${firstChoice}_${number}`;
        }
        takenIds.add(newId);
        newIds.set(id, newId);
    }

    return newIds;
};

export const parseThemeProfilesLocalState = (value: unknown): ParseThemeProfilesLocalStateResult => {
    if (!isRecord(value) || !Array.isArray(value.profiles)) {
        return { state: DEFAULT_THEME_PROFILES_LOCAL_STATE, changed: value !== undefined };
    }

    const sourceProfiles = value.profiles.slice(0, THEME_PROFILE_MAX_PROFILES);
    const newIds = assignFreeIdsToProfilesWithBuiltInIds(sourceProfiles);
    const followNewId = (id: unknown): unknown => (typeof id === 'string' ? newIds.get(id) ?? id : id);

    const profiles: ThemeProfileV1[] = [];
    let changed = newIds.size > 0;
    const seenIds = new Set<string>();

    for (const sourceProfile of sourceProfiles) {
        const newId = newIds.get(readProfileId(sourceProfile) ?? '');
        const parsedProfile = parseThemeProfile(isRecord(sourceProfile) && newId ? { ...sourceProfile, id: newId } : sourceProfile);
        if (!parsedProfile || seenIds.has(parsedProfile.profile.id) || isBuiltInThemeProfilePresetId(parsedProfile.profile.id)) {
            changed = true;
            continue;
        }

        profiles.push(parsedProfile.profile);
        seenIds.add(parsedProfile.profile.id);
        changed = changed || parsedProfile.changed;
    }

    if (value.profiles.length > THEME_PROFILE_MAX_PROFILES) {
        changed = true;
    }

    let activeProfileIds: ThemeProfileSelectionByMode;
    if (isRecord(value.activeProfileIds)) {
        activeProfileIds = {
            light: sanitizeActiveProfileId(followNewId(value.activeProfileIds.light), seenIds),
            dark: sanitizeActiveProfileId(followNewId(value.activeProfileIds.dark), seenIds),
        };
        if (stableStringify(activeProfileIds) !== stableStringify(value.activeProfileIds)) {
            changed = true;
        }
    } else {
        const legacyActiveProfileId = sanitizeActiveProfileId(followNewId(value.activeProfileId), seenIds);
        activeProfileIds = {
            light: legacyActiveProfileId,
            dark: legacyActiveProfileId,
        };
        if (legacyActiveProfileId !== null || value.activeProfileId !== undefined) {
            changed = true;
        }
    }

    if (value.activeProfileId !== undefined) {
        changed = true;
    }

    const state: ThemeProfilesLocalStateV1 = { profiles, activeProfileIds };
    return {
        state,
        changed: changed || stableStringify(state) !== stableStringify(value),
    };
};

export const migrateThemeProfileLocalStateTokenIds = (state: ThemeProfilesLocalStateV1): ParseThemeProfilesLocalStateResult => {
    let changed = false;
    const profiles = state.profiles.map((profile) => {
        const light = migrateThemeProfileOverrideTokenIds(profile.overrides.light);
        const dark = migrateThemeProfileOverrideTokenIds(profile.overrides.dark);
        if (light.migratedTokenIds.length === 0 && dark.migratedTokenIds.length === 0) {
            return profile;
        }

        changed = true;
        return {
            ...profile,
            overrides: sanitizeThemeProfileOverrides({
                light: light.overrides,
                dark: dark.overrides,
            }),
        };
    });

    return {
        state: { ...state, profiles },
        changed,
    };
};

export const ThemeProfilesLocalStateSchema: z.ZodType<ThemeProfilesLocalStateV1> = z
    .unknown()
    .transform((value) => parseThemeProfilesLocalState(value).state);

export const findThemeProfileById = (
    state: ThemeProfilesLocalStateV1,
    profileId: string | null | undefined,
): ThemeProfileV1 | null => (
    state.profiles.find((profile) => profile.id === profileId)
    ?? (isBuiltInThemeProfilePresetId(profileId) ? getBuiltInThemeProfileDefinition(profileId)?.profile ?? null : null)
);

export const getActiveThemeProfileIdForMode = (
    state: ThemeProfilesLocalStateV1,
    mode: ThemeProfileMode,
): string | null => state.activeProfileIds[mode] ?? null;

export const findActiveThemeProfileForMode = (
    state: ThemeProfilesLocalStateV1,
    mode: ThemeProfileMode,
): ThemeProfileV1 | null => (
    findThemeProfileById(state, getActiveThemeProfileIdForMode(state, mode))
    ?? findThemeProfileById(state, DEFAULT_THEME_PROFILE_SELECTION_BY_MODE[mode])
);

export const setActiveThemeProfileForMode = (
    state: ThemeProfilesLocalStateV1,
    mode: ThemeProfileMode,
    profileId: string | null,
): ThemeProfilesLocalStateV1 => ({
    ...state,
    activeProfileIds: {
        ...state.activeProfileIds,
        [mode]: findThemeProfileById(state, profileId) ? profileId : null,
    },
});

export const clearActiveThemeProfiles = (
    state: ThemeProfilesLocalStateV1,
): ThemeProfilesLocalStateV1 => ({
    ...state,
    activeProfileIds: DEFAULT_THEME_PROFILE_SELECTION_BY_MODE,
});

export const clearActiveThemeProfileReferences = (
    state: ThemeProfilesLocalStateV1,
    profileId: string,
): ThemeProfilesLocalStateV1 => ({
    ...state,
    activeProfileIds: {
        light: state.activeProfileIds.light === profileId ? null : state.activeProfileIds.light,
        dark: state.activeProfileIds.dark === profileId ? null : state.activeProfileIds.dark,
    },
});

export const isThemeProfileActive = (
    state: ThemeProfilesLocalStateV1,
    profileId: string,
): boolean => themeProfileModes.some((mode) => state.activeProfileIds[mode] === profileId);
