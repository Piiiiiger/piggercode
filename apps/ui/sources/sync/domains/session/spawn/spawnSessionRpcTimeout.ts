const DEFAULT_SPAWN_SESSION_RPC_TIMEOUT_MS = 5 * 60_000;
const MAX_SPAWN_SESSION_RPC_TIMEOUT_MS = 10 * 60_000;

function readBoundedTimeoutMsFromEnv(raw: string, fallback: number): number {
    const trimmed = raw.trim();
    if (!trimmed) return fallback;

    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed)) return fallback;

    return Math.max(fallback, Math.min(MAX_SPAWN_SESSION_RPC_TIMEOUT_MS, parsed));
}

export function readSpawnSessionRpcTimeoutMsFromEnv(): number {
    return readBoundedTimeoutMsFromEnv(
        String(process.env.EXPO_PUBLIC_PIGGERCODE_SPAWN_SESSION_RPC_TIMEOUT_MS ?? ''),
        DEFAULT_SPAWN_SESSION_RPC_TIMEOUT_MS,
    );
}

