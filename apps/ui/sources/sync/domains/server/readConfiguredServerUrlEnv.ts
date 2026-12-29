import { readWebRuntimeConfigServerUrl } from '@/sync/runtime/webRuntimeConfig';

function readFirstNonEmptyEnv(...values: Array<string | undefined>): string {
    for (const value of values) {
        const trimmed = String(value ?? '').trim();
        if (trimmed) return trimmed;
    }
    return '';
}

export function readConfiguredServerUrlEnv(): string {
    return readFirstNonEmptyEnv(
        readWebRuntimeConfigServerUrl(),
        process.env.EXPO_PUBLIC_PIGGERCODE_SERVER_URL,
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL,
        process.env.EXPO_PUBLIC_SERVER_URL,
    );
}
