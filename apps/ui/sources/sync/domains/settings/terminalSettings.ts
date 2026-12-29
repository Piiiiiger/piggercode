import type { Settings } from './settings';

/** The tmux a session opens in. Without one, its machine opens it in the tmux server PiggerCode manages. */
export type TerminalSpawnOptions = {
    mode: 'tmux';
    tmux: {
        sessionName: string;
        isolated: boolean;
        tmpDir: string | null;
    };
};

/**
 * Whether new sessions open in the tmux the settings name, not in the one PiggerCode manages. A machine's own choice
 * decides before the account's.
 */
export function usesCustomTmux(params: {
    settings: Pick<Settings, 'sessionTerminalHost' | 'sessionUseTmux' | 'sessionTmuxByMachineId'>;
    machineId: string | null;
}): boolean {
    const { settings, machineId } = params;
    const override = machineId ? settings.sessionTmuxByMachineId?.[machineId] : undefined;
    if (override) return override.useTmux;
    return settings.sessionTerminalHost === 'legacy'
        ? settings.sessionUseTmux
        : settings.sessionTerminalHost === 'tmux';
}

/** Stores a machine's own choice; `null` returns the machine to the account's. */
export function buildMachineTerminalSettingsPatch(params: {
    settings: Settings;
    machineId: string;
    customTmux: boolean | null;
}): Pick<Settings, 'sessionTmuxByMachineId'> {
    const { settings, machineId, customTmux } = params;
    const tmuxByMachineId = { ...settings.sessionTmuxByMachineId };
    if (customTmux === null) {
        delete tmuxByMachineId[machineId];
    } else {
        tmuxByMachineId[machineId] = {
            ...(tmuxByMachineId[machineId] ?? {
                sessionName: settings.sessionTmuxSessionName,
                isolated: settings.sessionTmuxIsolated,
                tmpDir: settings.sessionTmuxTmpDir,
            }),
            useTmux: customTmux,
        };
    }
    return { sessionTmuxByMachineId: tmuxByMachineId };
}

function normalizeTmuxSessionName(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    return value.trim();
}

function normalizeOptionalString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function resolveTerminalSpawnOptions(params: {
    settings: Settings;
    machineId: string | null;
}): TerminalSpawnOptions | null {
    const { settings, machineId } = params;
    if (!usesCustomTmux(params)) return null;

    const override = machineId ? settings.sessionTmuxByMachineId?.[machineId] : undefined;

    // NOTE: empty string means "use current/most recent tmux session".
    const sessionName = (override ? normalizeTmuxSessionName(override.sessionName) : null)
        ?? normalizeTmuxSessionName(settings.sessionTmuxSessionName)
        ?? 'happy';

    const isolated = override ? override.isolated : settings.sessionTmuxIsolated;

    const tmpDir = (override ? normalizeOptionalString(override.tmpDir) : null)
        ?? normalizeOptionalString(settings.sessionTmuxTmpDir)
        ?? null;

    return {
        mode: 'tmux',
        tmux: {
            sessionName,
            isolated,
            tmpDir,
        },
    };
}
