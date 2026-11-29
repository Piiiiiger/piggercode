import 'reflect-metadata';
import { initializeServerSentry } from '@/app/monitoring/sentry';
import { resolveServerFlavorFromEnv } from '@/config/backends';
import { registerProcessHandlers } from '@/utils/process/processHandlers';
import { resolveForcedShutdownExitCode } from '@/utils/process/shutdown';

async function run(): Promise<void> {
    const flavor = resolveServerFlavorFromEnv(process.env, 'full');
    process.env.HAPPY_SERVER_FLAVOR = flavor;
    process.env.PIGGERCODE_SERVER_FLAVOR = flavor;

    // Initialize Sentry before importing the server runtime so auto-instrumentation can patch dependencies (Fastify, etc).
    initializeServerSentry(process.env);
    registerProcessHandlers();

    const { startServer } = await import('@/startServer');
    await startServer(flavor);
}

void run()
    .then(() => {
        process.exit(resolveForcedShutdownExitCode('main', process.exitCode));
    })
    .catch((e) => {
        try {
            console.error(e);
        } catch {
            // ignore stderr write failures
        }
        process.exit(1);
    });
