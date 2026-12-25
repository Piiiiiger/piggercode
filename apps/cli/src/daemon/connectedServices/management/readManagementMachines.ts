import { compareVersions } from '@piggercode/cli-common/update';
import { CONNECTED_SERVICES_MANAGEMENT_MIN_CLI_VERSION } from '@piggercode/protocol';

import { getAccountEncryptionMode } from '@/api/connectedServices/connectedServiceCredentialApi';
import { fetchAccountMachines } from '@/api/machine/fetchAccountMachines';
import { readMachineMetadataText, readPublishedMachineMetadata } from '@/api/machine/readPublishedMachineMetadata';
import type { Credentials } from '@/persistence';

const ORDERABLE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+.*)?$/;

/** What the account's machine list says about launching with subscription logins. */
export type ManagementMachines = Readonly<{
  /**
   * The machines in use, online or not, whose CLI predates single-machine management: such a daemon would
   * still refresh and read subscription logins. A machine whose version cannot be read counts as outdated.
   */
  outdatedMachines: ReadonlyArray<string>;
  /** Whether the list has this machine as one in use: it is registered, and neither removed nor replaced. */
  thisMachineInUse: boolean;
}>;

/** An unreadable list keeps launches refused; on a relay connection, refreshing logins and reading their usage go on. */
export async function readManagementMachines(params: Readonly<{
  credentials: Credentials;
  machineId: string;
}>): Promise<ManagementMachines> {
  try {
    return await readFromRelay(params);
  } catch {
    return { outdatedMachines: ['(the machine list could not be read)'], thisMachineInUse: false };
  }
}

async function readFromRelay(params: Readonly<{
  credentials: Credentials;
  machineId: string;
}>): Promise<ManagementMachines> {
  const rows = await fetchAccountMachines({ credentials: params.credentials });
  if (!rows) throw new Error('The account machine inventory could not be read');
  const accountMode = await getAccountEncryptionMode({ token: params.credentials.token });
  const outdatedMachines: string[] = [];
  let thisMachineInUse = false;
  for (const row of rows) {
    // Removed and replaced machines never act again.
    if (row.revokedAt || row.replacedByMachineId) continue;
    if (row.id === params.machineId) thisMachineInUse = true;
    const metadata = readPublishedMachineMetadata(params.credentials, row, accountMode);
    const cliVersion = readMachineMetadataText(metadata, 'happyCliVersion');
    // `compareVersions` orders unparseable text lexically ("unknown" > "0.3.42"): only a
    // version it can order proves the machine honours the management setting.
    if (cliVersion && ORDERABLE_VERSION.test(cliVersion)
      && compareVersions(cliVersion, CONNECTED_SERVICES_MANAGEMENT_MIN_CLI_VERSION) >= 0) continue;
    outdatedMachines.push(readMachineMetadataText(metadata, 'host') ?? row.id);
  }
  return { outdatedMachines, thisMachineInUse };
}
