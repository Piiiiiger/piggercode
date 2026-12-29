import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyLightDefaultEnv, ensureHandyMasterSecret } from "@/flavors/light/env";
import { applyEnvValues, snapshotEnv, type EnvValues } from "./env";

export async function applyLightAuthTestEnv(overrides: EnvValues = {}): Promise<NodeJS.ProcessEnv> {
    // The master secret is written to the data folder: never the one of a relay on this computer.
    const dataDir = await mkdtemp(join(tmpdir(), "piggercode-relay-auth-"));
    try {
        applyEnvValues({ PIGGERCODE_SERVER_LIGHT_DATA_DIR: dataDir, ...overrides });
        applyLightDefaultEnv(process.env);
        await ensureHandyMasterSecret(process.env);
        return snapshotEnv();
    } finally {
        await rm(dataDir, { recursive: true, force: true });
    }
}
