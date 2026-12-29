import { mkdir } from 'node:fs/promises';
import { applyLightDefaultEnv } from '../sources/flavors/light/env';
import { runCommand } from './runCommand';

async function main() {
    const env: NodeJS.ProcessEnv = { ...process.env };
    applyLightDefaultEnv(env);

    await mkdir(env.HAPPY_SERVER_LIGHT_DATA_DIR!, { recursive: true });
    await mkdir(env.HAPPY_SERVER_LIGHT_FILES_DIR!, { recursive: true });
    await mkdir(env.HAPPY_SERVER_LIGHT_DB_DIR!, { recursive: true });

    await runCommand('yarn', ['-s', 'migrate:deploy'], env);
    await runCommand('yarn', ['-s', 'start:light'], env);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
