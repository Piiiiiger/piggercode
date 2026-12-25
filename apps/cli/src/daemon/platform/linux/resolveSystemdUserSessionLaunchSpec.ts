import type { HappyCliSubprocessLaunchSpec } from '@/utils/spawnHappyCLI';

import {
    buildSystemdUserScopedLaunchSpec,
    isSystemdUserResourceGovernorReady,
    type SystemdUserResourceGovernorExecFile,
    type SystemdUserScopedLaunchSpec,
} from './systemdUserResourceGovernor';

export async function resolveSystemdUserSessionLaunchSpec(params: Readonly<{
    launchSpec: HappyCliSubprocessLaunchSpec;
    environment: NodeJS.ProcessEnv;
    systemdUserResourceGovernorExecFile?: SystemdUserResourceGovernorExecFile;
}>): Promise<SystemdUserScopedLaunchSpec | null> {
    if (!await isSystemdUserResourceGovernorReady({
        environment: params.environment,
        execFile: params.systemdUserResourceGovernorExecFile,
    })) {
        return null;
    }

    return buildSystemdUserScopedLaunchSpec({ launchSpec: params.launchSpec });
}
