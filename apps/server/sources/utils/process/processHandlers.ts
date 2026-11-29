import { log } from '@/utils/logging/log';
import { initiateShutdown } from './shutdown';
import * as Sentry from '@sentry/node';

const STDIO_ERROR_GUARD_INSTALLED = Symbol.for('piggercode.server.stdioErrorGuardInstalled');

type StdioStreamLike = {
    on?: (event: 'error', listener: (error: unknown) => void) => unknown;
    [STDIO_ERROR_GUARD_INSTALLED]?: boolean;
};

function attachStdioErrorGuard(stream: unknown): void {
    const candidate = stream as StdioStreamLike | undefined;
    if (!candidate || typeof candidate.on !== 'function' || candidate[STDIO_ERROR_GUARD_INSTALLED]) {
        return;
    }
    candidate[STDIO_ERROR_GUARD_INSTALLED] = true;
    candidate.on('error', () => {
        // Redirected stdout/stderr files or pipes can emit ENOSPC/EPIPE; ignore rather than crashing the process.
    });
}

function safeWriteConsoleError(...args: unknown[]): void {
    try {
        console.error(...args);
    } catch {
        // Ignore stderr write errors during fatal handling so shutdown and non-zero exit still complete.
    }
}

export function registerProcessHandlers(): void {
    attachStdioErrorGuard(process.stdout);
    attachStdioErrorGuard(process.stderr);

    if ((globalThis as any).__HAPPY_PROCESS_HANDLERS_INSTALLED) {
        return;
    }
    (globalThis as any).__HAPPY_PROCESS_HANDLERS_INSTALLED = true;

    // Process-level error handling
    process.on('uncaughtException', (error) => {
        void handleFatal('uncaughtException', error);
    });

    process.on('unhandledRejection', (reason, promise) => {
        void handleFatal('unhandledRejection', reason, promise);
    });

    process.on('warning', (warning) => {
        log({
            module: 'process-warning',
            level: 'warn',
            name: warning.name,
            stack: warning.stack
        }, `Process Warning: ${warning.message}`);
    });

    // Log when the process is about to exit
    process.on('exit', (code) => {
        if (code !== 0) {
            log({
                module: 'process-exit',
                level: 'error',
                exitCode: code
            }, `Process exiting with code: ${code}`);
        } else {
            log({
                module: 'process-exit',
                level: 'info',
                exitCode: code
            }, 'Process exiting normally');
        }
    });
}

let fatalInProgress = false;
async function handleFatal(type: 'uncaughtException' | 'unhandledRejection', reason: unknown, promise?: unknown): Promise<void> {
    if (fatalInProgress) {
        // Avoid silently dropping secondary fatal events (can happen during cascading failures).
        log(
            {
                module: 'process-error',
                level: 'warn',
                suppressed: true,
                fatalType: type,
                reason: String(reason),
                ...(promise ? { promise: String(promise) } : {}),
            },
            'Suppressed fatal event (already handling a fatal)',
        );
        return;
    }
    fatalInProgress = true;

    const errorMsg = reason instanceof Error ? reason.message : String(reason);
    const errorStack = reason instanceof Error ? reason.stack : undefined;
    const errorName = reason instanceof Error ? reason.name : undefined;

    log(
        {
            module: 'process-error',
            level: 'error',
            stack: errorStack,
            name: errorName,
            reason: String(reason),
            ...(promise ? { promise: String(promise) } : {}),
        },
        type === 'uncaughtException' ? `Uncaught Exception: ${errorMsg}` : `Unhandled Rejection: ${errorMsg}`,
    );

    try {
        if (Sentry.getClient()) {
            const err = reason instanceof Error ? reason : new Error(String(reason));
            Sentry.captureException(err);
            await Sentry.flush(2_000);
        }
    } catch {
        // ignore Sentry failures during fatal error handling
    }

    if (type === 'uncaughtException') {
        safeWriteConsoleError('Uncaught Exception:', reason);
    } else {
        safeWriteConsoleError('Unhandled Rejection at:', promise, 'reason:', reason);
    }

    process.exitCode = 1;

    try {
        await initiateShutdown(`fatal:${type}`);
    } catch (e) {
        safeWriteConsoleError('Fatal shutdown handler failure:', e);
    }

    // In tests we never want to hard-exit the runner.
    const shouldExit =
        process.env.HAPPY_EXIT_ON_FATAL !== '0' &&
        process.env.HAPPY_EXIT_ON_FATAL !== 'false' &&
        process.env.NODE_ENV !== 'test';

    if (shouldExit) {
        process.exit(1);
        return;
    }

    // In non-exiting modes (tests / HAPPY_EXIT_ON_FATAL=0), allow subsequent fatal handlers to run.
    fatalInProgress = false;
}
