import { runLightServerMain } from '@/flavors/light/main';
import { resolveForcedShutdownExitCode } from '@/utils/process/shutdown';

void runLightServerMain()
    .then(() => {
        const exitCode = resolveForcedShutdownExitCode('main.light', process.exitCode);
        if (exitCode !== 0) {
            process.exit(exitCode);
        }
    })
    .catch((error) => {
        try {
            console.error(error);
        } catch {
            // ignore stderr write failures
        }
        process.exit(1);
    });
