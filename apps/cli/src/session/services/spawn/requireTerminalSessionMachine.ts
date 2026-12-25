import { SPAWN_SESSION_ERROR_CODES } from '@piggercode/protocol';

import { getAccountEncryptionMode } from '@/api/connectedServices/connectedServiceCredentialApi';
import { fetchAccountMachine } from '@/api/machine/fetchAccountMachine';
import { readMachineMetadataText, readPublishedMachineMetadata } from '@/api/machine/readPublishedMachineMetadata';
import {
  inspectDaemonRunningStateAndCleanupStaleState,
  isDaemonRunningCurrentlyInstalledHappyVersion,
} from '@/daemon/controlClient';
import type { Credentials } from '@/persistence';
import { resolveSuccessorMachineId } from '@/session/transport/rpc/machineRpc';

/**
 * Lets a start through only to a machine whose PiggerCode opens the agent's own terminal. An older one takes the same
 * request and opens a chat, which nothing reads any more, so it must not be sent the request at all.
 *
 * `machineId` null names the service running on this computer.
 */
export async function requireTerminalSessionMachine(params: Readonly<{
  credentials: Credentials;
  machineId: string | null;
}>): Promise<void> {
  // A service here of this very version needs no question to the relay, which may not have heard from it yet.
  if (await isDaemonRunningCurrentlyInstalledHappyVersion({ expectedMachineId: params.machineId })) return;
  const machineId = params.machineId ?? await readServiceMachineId();
  // Nothing runs here: the start says so itself.
  if (machineId === undefined) return;

  let machine = machineId ? await fetchAccountMachine({ credentials: params.credentials, machineId }) : null;
  if (machine?.replacedByMachineId) {
    // A replaced machine never says anything new: its requests are answered by the one that took its place.
    const successorId = await resolveSuccessorMachineId({ credentials: params.credentials, machineId: machine.id });
    machine = successorId ? await fetchAccountMachine({ credentials: params.credentials, machineId: successorId }) : machine;
  }
  const metadata = machine
    ? readPublishedMachineMetadata(
      params.credentials,
      machine,
      await getAccountEncryptionMode({ token: params.credentials.token }),
    )
    : null;
  if (metadata?.daemonNativeTerminalSessionsSupported === true) return;
  const version = readMachineMetadataText(metadata, 'happyCliVersion');
  const name = readMachineMetadataText(metadata, 'host') ?? machineId ?? 'this computer';
  throw Object.assign(
    new Error(
      `PiggerCode${version ? ` ${version}` : ''} on "${name}" does not say that it opens terminal sessions. `
      + 'Update it there and restart its service, then try again.',
    ),
    { code: SPAWN_SESSION_ERROR_CODES.DAEMON_UPGRADE_REQUIRED },
  );
}

/** The machine the service here runs as: undefined when none runs, null when it does not say. */
async function readServiceMachineId(): Promise<string | null | undefined> {
  const service = await inspectDaemonRunningStateAndCleanupStaleState();
  return 'state' in service ? service.state?.machineId?.trim() || null : undefined;
}
