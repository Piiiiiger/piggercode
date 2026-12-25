import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata } from '@/api/types';
import { configuration } from '@/configuration';
import { notifyDaemonSessionStarted, SERVICE_NOT_RUNNING_MESSAGE } from '@/daemon/controlClient';
import { writeTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { logger } from '@/ui/logger';
import { updateAgentStateBestEffort } from '@/api/session/sessionWritesBestEffort';

type DaemonReportDeps = Readonly<{
    notifyDaemonSessionStartedFn?: typeof notifyDaemonSessionStarted;
    sleepFn?: (ms: number) => Promise<void>;
    nowFn?: () => number;
    retryTimeoutMs?: number;
    retryIntervalMs?: number;
}>;

function isTransientDaemonReportError(error: string): boolean {
    const normalized = error.trim().toLowerCase();
    if (!normalized) return false;
    return (
        error === SERVICE_NOT_RUNNING_MESSAGE ||
        normalized.includes('request failed') ||
        normalized.includes('unauthorized') ||
        normalized.includes('timeout') ||
        normalized.includes('fetch failed') ||
        normalized.includes('econn') ||
        normalized.includes('network')
    );
}

function resolveDaemonReportRetryValue(raw: string | undefined, fallback: number, bounds: { min: number; max: number }): number {
    const value = (raw ?? '').trim();
    if (!value) return fallback;
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(bounds.max, Math.max(bounds.min, parsed));
}

export function primeAgentStateForUi(session: ApiSessionClient, logPrefix: string): void {
    // Bump agentStateVersion early so the UI can reliably treat the agent as "ready" to receive messages.
    // The server does not currently persist agentState during initial session creation; it starts at version 0
    // and only changes via 'update-state'. The UI uses agentStateVersion > 0 as its readiness signal.
    updateAgentStateBestEffort(
        session,
        (currentState) => ({ ...currentState }),
        logPrefix,
        'prime agent state for ui',
    );
}

/**
 * Writes down in which window the session runs, so that `attach` finds it. The daemon, which opened the
 * window, writes the exact record; this one never replaces that.
 */
export async function persistTerminalAttachmentInfoIfNeeded(opts: {
    sessionId: string;
    terminal: Metadata['terminal'] | undefined;
}): Promise<void> {
    if (!opts.terminal) return;
    try {
        await writeTerminalAttachmentInfo({
            happyHomeDir: configuration.happyHomeDir,
            sessionId: opts.sessionId,
            terminal: opts.terminal,
        });
    } catch (error) {
        logger.debug('[START] Failed to persist terminal attachment info', error);
    }
}

/**
 * Tells the daemon that this process has the session now. The daemon started the process and can be
 * busy or restarting at that moment, so the report is repeated for a while.
 */
export async function reportSessionToDaemonIfRunning(
    opts: Readonly<{ sessionId: string; metadata: Metadata }>,
    deps: DaemonReportDeps = {},
): Promise<void> {
    const notifyFn = deps.notifyDaemonSessionStartedFn ?? notifyDaemonSessionStarted;
    const sleepFn = deps.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const nowFn = deps.nowFn ?? (() => Date.now());
    const retryIntervalMs = deps.retryIntervalMs
        ?? resolveDaemonReportRetryValue(process.env.PIGGERCODE_DAEMON_REPORT_SESSION_RETRY_INTERVAL_MS, 250, { min: 50, max: 10_000 });
    const retryTimeoutMs = deps.retryTimeoutMs
        ?? resolveDaemonReportRetryValue(process.env.PIGGERCODE_DAEMON_REPORT_SESSION_RETRY_TIMEOUT_MS, 90_000, { min: 0, max: 120_000 });
    const attemptTimeoutMs = Math.min(
        resolveDaemonReportRetryValue(process.env.PIGGERCODE_DAEMON_REPORT_SESSION_HTTP_TIMEOUT_MS, 10_000, { min: 100, max: 30_000 }),
        Math.max(100, retryTimeoutMs),
    );

    const startedAt = nowFn();
    for (let attempt = 1; ; attempt += 1) {
        logger.debug(`[START] Reporting session ${opts.sessionId} to daemon (attempt ${attempt})`);
        let failure: unknown;
        try {
            const result = await notifyFn(opts.sessionId, opts.metadata, { timeoutMs: attemptTimeoutMs });
            if (!result?.error) {
                logger.debug(`[START] Reported session ${opts.sessionId} to daemon`);
                return;
            }
            failure = result.error;
        } catch (error) {
            failure = error;
        }
        const message = failure instanceof Error ? failure.message : String(failure ?? '');
        if (!isTransientDaemonReportError(message) || nowFn() - startedAt >= retryTimeoutMs) {
            logger.debug('[START] Failed to report to daemon (may not be running):', failure);
            return;
        }
        await sleepFn(retryIntervalMs);
    }
}
