import { ApiClient } from '@/api/api';
import type { MachineMetadata } from '@/api/types';
import { ensureMachineRegistered } from '@/api/machine/ensureMachineRegistered';
import type { Credentials } from '@/persistence';
import { readDaemonState, readSettings } from '@/persistence';

const MISSING_MACHINE_ID_MESSAGE =
  '[START] No machine ID found in settings. Please report this issue on https://github.com/Piiiiiger/piggercode/issues';

const silentRecoveryLogger = {
  info: () => undefined,
} as const;

/** A running daemon has registered this computer already. */
async function isRegisteredByDaemon(): Promise<boolean> {
  const daemonState = await readDaemonState();
  if (!daemonState?.pid) return false;

  try {
    process.kill(daemonState.pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function initializeBackendApiContext(opts: {
  credentials: Credentials;
  machineMetadata: MachineMetadata;
  suppressMachineRegistrationRecoveryLogs?: boolean;
}): Promise<{
  api: ApiClient;
  machineId: string;
}> {
  const api = await ApiClient.create(opts.credentials);
  const settings = await readSettings();
  const machineId = settings?.machineId;
  if (!machineId) {
    console.error(MISSING_MACHINE_ID_MESSAGE);
    process.exit(1);
  }
  if (await isRegisteredByDaemon()) {
    return { api, machineId };
  }
  const { machineId: registeredMachineId } = await ensureMachineRegistered({
    api,
    machineId,
    metadata: opts.machineMetadata,
    caller: 'initializeBackendApiContext',
    ...(opts.suppressMachineRegistrationRecoveryLogs ? { recoveryLogger: silentRecoveryLogger } : {}),
  });
  return { api, machineId: registeredMachineId };
}
