import type { TransferEndpointCandidate } from '@piggercode/protocol';

import {
  requestDirectPeerTransferToFile,
} from '@/machines/transfer/directPeerTransport';
import type { TransferPayloadFileResult } from '@/machines/transfer/transferPayloadFileSink';
import {
  requestServerRoutedTransferToFile,
  type MachineTransferChannel,
} from '@/machines/transfer/serverRoutedTransport';

import { readWorkspaceReplicationSourceOfferFromFile } from './workspaceReplicationSourceOfferFileFormat';

type WorkspaceReplicationTransfersDependencies = Readonly<{
  requestDirectPeerTransferToFile: typeof requestDirectPeerTransferToFile;
  requestServerRoutedTransferToFile: typeof requestServerRoutedTransferToFile;
  readWorkspaceReplicationSourceOfferFromFile: typeof readWorkspaceReplicationSourceOfferFromFile;
}>;

export type WorkspaceReplicationTransfers = Readonly<{
  requestDirectPeerBlobPackToFile: (input: Readonly<{
    transferId: string;
    endpointCandidates: readonly TransferEndpointCandidate[];
    destinationPath: string;
    openBody?: unknown;
    timeoutMs?: number;
  }>) => Promise<TransferPayloadFileResult>;
  requestServerRoutedBlobPackToFile: (input: Readonly<{
    transferId: string;
    sourceMachineId: string;
    machineTransferChannel: MachineTransferChannel;
    destinationPath: string;
    openBody?: unknown;
    timeoutMs?: number;
  }>) => Promise<TransferPayloadFileResult>;
}>;

export function createWorkspaceReplicationTransfers(
  dependencies: Partial<WorkspaceReplicationTransfersDependencies> = {},
): WorkspaceReplicationTransfers {
  const requestDirectPeerBlobPackToFile =
    dependencies.requestDirectPeerTransferToFile ?? requestDirectPeerTransferToFile;
  const requestServerRoutedBlobPackToFile =
    dependencies.requestServerRoutedTransferToFile ?? requestServerRoutedTransferToFile;

  return {
    requestDirectPeerBlobPackToFile: async (input) =>
      await requestDirectPeerBlobPackToFile({
        transferId: input.transferId,
        endpointCandidates: input.endpointCandidates,
        destinationPath: input.destinationPath,
        ...(input.openBody !== undefined ? { openBody: input.openBody } : {}),
        ...(typeof input.timeoutMs === 'number' ? { timeoutMs: input.timeoutMs } : {}),
      }),
    requestServerRoutedBlobPackToFile: async (input) =>
      await requestServerRoutedBlobPackToFile({
        transferId: input.transferId,
        sourceMachineId: input.sourceMachineId,
        machineTransferChannel: input.machineTransferChannel,
        destinationPath: input.destinationPath,
        ...(input.openBody !== undefined ? { openBody: input.openBody } : {}),
        ...(typeof input.timeoutMs === 'number' ? { timeoutMs: input.timeoutMs } : {}),
      }),
  };
}
