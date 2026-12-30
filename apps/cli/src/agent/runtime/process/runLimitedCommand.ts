import { spawn } from 'child_process';

import { killProcessTree } from './killProcessTree';

export type LimitedCommandResult = Readonly<{
    /** How it ended: by itself, never started, or ended here before it was done. */
    end: 'finished' | 'notStarted' | 'timedOut' | 'outputLimit' | 'cancelled';
    stdout: string;
    stderr: string;
    /** -1 unless the program finished by itself. */
    exitCode: number;
}>;

type ChildStdinLike = {
    writable?: boolean;
    destroyed?: boolean;
    once?: (event: 'error', listener: (error: unknown) => void) => void;
    write: (chunk: string) => void;
    end: () => void;
};

function writeChildStdin(childStdin: ChildStdinLike | null | undefined, stdin: string | undefined): void {
    if (!childStdin) return;
    childStdin.once?.('error', () => {
        // Best-effort: stdin can be closed if command exits early.
    });
    if (childStdin.destroyed) return;

    try {
        if (stdin !== undefined) {
            childStdin.write(stdin);
        }
    } catch {
        return;
    }

    if (childStdin.destroyed || childStdin.writable === false) return;
    try {
        childStdin.end();
    } catch {
        // Best-effort cleanup.
    }
}

/**
 * Runs a program and gives back what it wrote. Out of time, past `maxOutputBytes` (both outputs together) or once
 * `signal` aborts, it is ended before it is done: the first of these answers at once, as a process a hung folder holds
 * cannot end before that folder's connection does, and the program ends in the background with the processes it started
 * (git's filters and hooks), which would otherwise run on.
 */
export function runLimitedCommand(input: Readonly<{
    file: string;
    args: readonly string[];
    cwd: string;
    env?: NodeJS.ProcessEnv;
    stdin?: string;
    maxOutputBytes: number;
    timeoutMs?: number;
    signal?: AbortSignal;
}>): Promise<LimitedCommandResult> {
    const { signal, maxOutputBytes } = input;
    if (signal?.aborted) return Promise.resolve({ end: 'cancelled', stdout: '', stderr: '', exitCode: -1 });
    return new Promise((resolvePromise) => {
        const child = spawn(input.file, [...input.args], {
            cwd: input.cwd,
            env: input.env ?? process.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });

        const written: Record<'stdout' | 'stderr', Buffer[]> = { stdout: [], stderr: [] };
        // Read only once it is all there: a chunk can end within a character.
        const read = (channel: 'stdout' | 'stderr') => Buffer.concat(written[channel]).toString();
        let outputBytes = 0;
        let resolved = false;

        const done = (end: LimitedCommandResult['end'], result: Partial<LimitedCommandResult> = {}) => {
            if (resolved) return;
            resolved = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            resolvePromise({ end, stdout: read('stdout'), stderr: read('stderr'), exitCode: -1, ...result });
        };
        const endEarly = (end: LimitedCommandResult['end']) => {
            if (resolved) return;
            done(end);
            void killProcessTree(child).catch(() => undefined);
        };
        const collect = (channel: 'stdout' | 'stderr') => (data: Buffer | string) => {
            if (resolved) return;
            const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
            const kept = chunk.subarray(0, maxOutputBytes - outputBytes);
            written[channel].push(kept);
            outputBytes += kept.length;
            if (kept.length < chunk.length) endEarly('outputLimit');
        };
        const timer = input.timeoutMs === undefined ? undefined : setTimeout(() => endEarly('timedOut'), input.timeoutMs);
        function cancel(): void {
            endEarly('cancelled');
        }

        signal?.addEventListener('abort', cancel, { once: true });
        child.stdout.on('data', collect('stdout'));
        child.stderr.on('data', collect('stderr'));
        child.on('error', (error) => done('notStarted', { stderr: error.message }));
        child.on('close', (exitCode) => done('finished', { exitCode: typeof exitCode === 'number' ? exitCode : -1 }));
        writeChildStdin(child.stdin, input.stdin);
    });
}
