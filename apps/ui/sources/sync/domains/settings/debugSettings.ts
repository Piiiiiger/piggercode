const WEB_FLAG_KEY = 'PIGGERCODE_DEBUG_SETTINGS_SYNC';

function readWebFlag(): boolean {
    try {
        if (typeof window === 'undefined') return false;
        const v = window.localStorage?.getItem(WEB_FLAG_KEY);
        if (!v) return false;
        const normalized = v.trim().toLowerCase();
        return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
    } catch {
        return false;
    }
}

/**
 * Opt-in debug switch for verbose settings sync logging.
 *
 * - Web: `localStorage.setItem('PIGGERCODE_DEBUG_SETTINGS_SYNC', '1')` then reload
 * - Native: set env `EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC=1`
 */
export function isSettingsSyncDebugEnabled(env: Record<string, string | undefined> = process.env): boolean {
    const fromEnv = env.EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC;
    if (typeof fromEnv === 'string') {
        const n = fromEnv.trim().toLowerCase();
        if (n === '1' || n === 'true' || n === 'yes' || n === 'on') return true;
    }
    // Avoid importing react-native here (breaks node/vitest due to Flow syntax in RN entrypoint).
    // Web-only fallback: allow toggling via localStorage.
    return typeof window !== 'undefined' ? readWebFlag() : false;
}

function safeKeys(obj: unknown): string[] {
    if (!obj || typeof obj !== 'object') return [];
    return Object.keys(obj as Record<string, unknown>);
}

type SettingsLike = Readonly<{
    schemaVersion?: number;
    favoriteDirectories?: unknown;
    favoriteMachines?: unknown;
    promptStacksV1?: unknown;
    promptFoldersV1?: unknown;
    promptInvocationsV1?: unknown;
    promptRegistrySourcesV1?: unknown;
    contextSelectionsV1?: unknown;
}>;

function safeArrayCount(value: unknown): number | null {
    return Array.isArray(value) ? value.length : null;
}

function safeObjectKeyCount(value: unknown): number | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? Object.keys(value as Record<string, unknown>).length
        : null;
}

export function summarizeSettingsDelta(delta: Partial<SettingsLike>): Record<string, unknown> {
    return { keys: safeKeys(delta).sort() };
}

export function summarizeSettings(settings: Partial<SettingsLike>, extra?: { version?: number | null }): Record<string, unknown> {
    return {
        ...(extra ? extra : {}),
        schemaVersion: (settings as any)?.schemaVersion ?? null,
        favoriteDirectoriesCount: safeArrayCount((settings as any)?.favoriteDirectories),
        favoriteMachinesCount: safeArrayCount((settings as any)?.favoriteMachines),
        promptStacksCodingCount: safeArrayCount((settings as any)?.promptStacksV1?.surfaces?.coding),
        promptFoldersCount: safeArrayCount((settings as any)?.promptFoldersV1?.folders),
        promptInvocationsCount: safeArrayCount((settings as any)?.promptInvocationsV1?.entries),
        promptRegistrySourcesCount: safeArrayCount((settings as any)?.promptRegistrySourcesV1?.sources),
        contextSelectionsCount: safeObjectKeyCount((settings as any)?.contextSelectionsV1?.selectionsByKey),
    };
}

export function dbgSettings(
    label: string,
    data?: Record<string, unknown>,
    opts?: { force?: boolean; env?: Record<string, string | undefined> }
) {
    const enabled = isSettingsSyncDebugEnabled(opts?.env);
    if (!enabled && !opts?.force) return;
    try {
        // eslint-disable-next-line no-console
        console.log(`[settings-sync] ${label}`, data ?? {});
    } catch {
        // ignore
    }
}

export function warnSettings(
    label: string,
    data?: Record<string, unknown>,
    opts?: { force?: boolean; env?: Record<string, string | undefined> }
) {
    const enabled = isSettingsSyncDebugEnabled(opts?.env);
    if (!enabled && !opts?.force) return;
    try {
        // eslint-disable-next-line no-console
        console.warn(`[settings-sync] ${label}`, data ?? {});
    } catch {
        // ignore
    }
}
