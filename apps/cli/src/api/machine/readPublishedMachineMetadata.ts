import type { Credentials } from '@/persistence';

import type { AccountMachineInventoryRow } from './fetchAccountMachines';
import { decodeMachineStoredContent } from './machineStoredContent';
import { resolvePublishedMachineContent, type MachineRegistrationContent } from './resolveMachineRegistrationContent';

/** What a machine last published about itself; null when it published nothing, or nothing this login can open. */
export function readPublishedMachineMetadata(
  credentials: Credentials,
  machine: AccountMachineInventoryRow,
  accountMode: MachineRegistrationContent['accountMode'],
): Readonly<Record<string, unknown>> | null {
  if (!machine.metadata) return null;
  try {
    const { context } = resolvePublishedMachineContent(credentials, machine.dataEncryptionKey, accountMode);
    const metadata = decodeMachineStoredContent<unknown>(context, machine.metadata);
    return metadata && typeof metadata === 'object' ? metadata as Readonly<Record<string, unknown>> : null;
  } catch {
    return null;
  }
}

/** One of the texts in it; null when it is missing or empty. */
export function readMachineMetadataText(
  metadata: Readonly<Record<string, unknown>> | null,
  field: 'happyCliVersion' | 'host',
): string | null {
  const value = metadata?.[field];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
