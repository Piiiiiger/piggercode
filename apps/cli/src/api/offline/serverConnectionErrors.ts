import chalk from 'chalk';
import { writeConsoleLogBestEffort } from '@/utils/writeConsoleBestEffort';

/** The network errors that mean the relay cannot be reached. */
export const NETWORK_ERROR_CODES = [
    'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNABORTED',
    'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH'
] as const;

/** Check if error code indicates server unreachable */
export function isNetworkError(code: string | undefined): boolean {
    return code !== undefined && (NETWORK_ERROR_CODES as readonly string[]).includes(code);
}

export function readNormalizedErrorCode(error: unknown): string | null {
    if (!error || typeof error !== 'object') {
        return null;
    }

    const raw = (error as { code?: unknown }).code;
    if (typeof raw !== 'string') {
        return null;
    }

    const normalized = raw.trim().toUpperCase();
    return normalized.length > 0 ? normalized : null;
}

/** Maps error codes to human-readable descriptions - exported for discoverability */
export const ERROR_DESCRIPTIONS: Record<string, string> = {
    // Network errors (Node.js)
    ECONNREFUSED: 'server not accepting connections',
    ENOTFOUND: 'server hostname not found',
    ETIMEDOUT: 'connection timed out',
    ECONNABORTED: 'request timed out before the server responded',
    ECONNRESET: 'connection reset by server',
    EHOSTUNREACH: 'server host unreachable',
    ENETUNREACH: 'network unreachable',
    // HTTP errors
    '401': 'authentication failed - run `piggercode auth`',
    '403': 'access forbidden',
    '404': 'endpoint not found, check server deployment',
    '500': 'server internal error',
    '502': 'bad gateway',
    '503': 'service unavailable',
};

/** Failure context for accumulating multiple failures into one warning */
export type OfflineFailure = {
    operation: string;
    caller?: string;
    errorCode?: string;
    url?: string;
    details?: string[];  // Additional context lines, each printed on new line with arrow
};

/**
 * Coordinates offline warnings across multiple API callers.
 *
 * When server goes down, session + machine API calls both fail. This class
 * consolidates those into one clear message with all failure details, then
 * suppresses duplicates until recovery. Call recover() when back online to
 * re-enable warnings for future disconnections.
 */
class OfflineState {
    private state: 'online' | 'offline' = 'online';
    private failures = new Map<string, OfflineFailure>(); // Dedupe by operation

    /** Report failure - accumulates context, prints once on first offline transition */
    fail(failure: OfflineFailure): void {
        this.failures.set(failure.operation, failure);
        if (this.state === 'online') {
            this.state = 'offline';
            this.print();
        }
    }

    /** Reset on reconnection */
    recover(): void {
        this.state = 'online';
        this.failures.clear();
    }

    /** Check current state */
    isOffline(): boolean { return this.state === 'offline'; }

    /** Reset for testing - clears all state */
    reset(): void {
        this.state = 'online';
        this.failures.clear();
    }

    private print(): void {
        const summary = [...this.failures.values()]
            .map(f => {
                const desc = f.errorCode
                    ? `${f.errorCode} - ${ERROR_DESCRIPTIONS[f.errorCode] || 'unknown error'}`
                    : 'unknown error';
                const url = f.url ? ` at ${f.url}` : '';
                return `${f.operation} failed: ${desc}${url}`;
            })
            .join('; ');
        writeConsoleLogBestEffort(`⚠️  PiggerCode server unreachable: ${summary}`);

        // Print detail lines if present - consistent 3-space indent with arrow
        const allDetails = [...this.failures.values()]
            .flatMap(f => f.details || []);
        allDetails.forEach(line => writeConsoleLogBestEffort(chalk.yellow(`   → ${line}`)));
    }
}

/** Shared singleton: fail() on errors, recover() once the relay answers again. */
export const connectionState = new OfflineState();
