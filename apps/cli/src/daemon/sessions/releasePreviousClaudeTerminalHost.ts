import type { TerminalHostAdapter } from '@/integrations/terminalHost/_types';
import { evaluateTerminalHostLivenessForRecovery } from '@/integrations/terminalHost/livenessPolicy';
import { hasClaudeEndpointDescriptorForSession } from '@/backends/claude/endpointRecovery/claudeEndpointArtifacts';
import { notifyTerminalAttachmentRetiredThroughCatalog } from '@/backends/catalog';
import {
  readTerminalAttachmentInfo as readDefaultTerminalAttachmentInfo,
  removeTerminalAttachmentInfo as removeDefaultTerminalAttachmentInfo,
  type BoundTerminalAttachmentInfo,
  type ExactTerminalAttachmentInfo,
  type TerminalAttachmentInfo,
} from '@/terminal/attachment/terminalAttachmentInfo';
import {
  executeConfirmedDeadTerminalAttachmentRetirement,
  executeTerminalHostDisposition,
} from '@/terminal/attachment/terminalHostDisposition';
import { buildLegacyTerminalAttachmentHostHandle } from '@/terminal/attachment/legacyTerminalAttachmentHandle';
import { logger } from '@/ui/logger';
import type { ExactTerminalControlServiceabilityRetirement } from './retireTerminalControlServiceability';

type TerminalHostAdapters = Readonly<Partial<Record<TerminalHostAdapter['kind'], TerminalHostAdapter>>>;

export type PreviousTerminalHostFenceReason =
  | 'previous_host_still_open'
  | 'host_probe_inconclusive'
  | 'host_retirement_failed';

const FENCE_MESSAGES: Readonly<Record<PreviousTerminalHostFenceReason, string>> = {
  previous_host_still_open: 'The previous terminal window of this session is still open, and something may still run in it. Close that window, then open the session again.',
  host_probe_inconclusive: 'PiggerCode could not tell whether the previous terminal window of this session is still open. Try again in a moment.',
  host_retirement_failed: 'PiggerCode could not let go of the previous terminal window of this session. Try again in a moment.',
};

export class PreviousTerminalHostFenceError extends Error {
  constructor(readonly reason: PreviousTerminalHostFenceReason) {
    super(FENCE_MESSAGES[reason]);
    this.name = 'PreviousTerminalHostFenceError';
  }
}

/**
 * Lets go of the window a Claude session ran in before, so that it can be opened again in a new one. A window that is
 * gone only leaves its descriptor behind. The host of a Claude chat from an older version outlives its runner: with
 * that runner proven absent it is closed, and the conversation goes on in the new terminal. Anything less certain
 * refuses the start, because two windows would write to one conversation.
 */
export async function releasePreviousClaudeTerminalHost(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
  loadTerminalHostAdapters: () => Promise<TerminalHostAdapters>;
  proveExactSessionRunnerAbsent: () => Promise<boolean>;
  readTerminalAttachmentInfo?: (input: Readonly<{
    happyHomeDir: string;
    sessionId: string;
  }>) => Promise<TerminalAttachmentInfo | null>;
  removeTerminalAttachmentInfo?: (input: Readonly<{
    happyHomeDir: string;
    sessionId: string;
    expectedAttachmentId?: string;
    expectedLegacyAttachment?: Extract<TerminalAttachmentInfo, Readonly<{ version: 1 }>>;
    expectedTerminal?: TerminalAttachmentInfo['terminal'];
  }>) => Promise<boolean>;
  onExactTerminalAttachmentRetired?: (input: Readonly<{
    happyHomeDir: string;
    sessionId: string;
    attachmentInfo: BoundTerminalAttachmentInfo;
  }>) => Promise<void>;
  retireExactTerminalControlServiceability: (input: Readonly<{
    happyHomeDir: string;
    sessionId: string;
    attachmentInfo: BoundTerminalAttachmentInfo;
  }>) => Promise<ExactTerminalControlServiceabilityRetirement | void>;
}>): Promise<void> {
  const { happyHomeDir, sessionId } = params;
  const attachmentInfo = await (params.readTerminalAttachmentInfo ?? readDefaultTerminalAttachmentInfo)({ happyHomeDir, sessionId });
  // A borrowed terminal belongs to the live foreground wrapper and is never closed here.
  if (!attachmentInfo || attachmentInfo.version === 3) return;

  const handle = attachmentInfo.version === 2
    ? attachmentInfo.handle
    : buildLegacyTerminalAttachmentHostHandle(attachmentInfo, happyHomeDir);
  const adapter = handle ? (await params.loadTerminalHostAdapters())[handle.kind] : undefined;
  if (!handle || !adapter) return;

  const beforeDescriptorRetirement = async (retirement: Readonly<{
    attachmentInfo: ExactTerminalAttachmentInfo;
  }>): Promise<void> => {
    if (retirement.attachmentInfo.version !== 2) throw new Error('borrowed_terminal_attachment_is_not_recoverable');
    await params.retireExactTerminalControlServiceability({ happyHomeDir, sessionId, attachmentInfo: retirement.attachmentInfo });
  };
  const releaseArtifacts = async (): Promise<void> => {
    if (attachmentInfo.version !== 2) return;
    await (params.onExactTerminalAttachmentRetired ?? notifyTerminalAttachmentRetiredThroughCatalog)({
      happyHomeDir,
      sessionId,
      attachmentInfo,
    }).catch((error) => {
      logger.debug('[DAEMON RUN] Previous terminal host released; Claude endpoint cleanup remains pending', {
        sessionId,
        attachmentId: attachmentInfo.attachmentId,
        error,
      });
    });
  };
  const readAttachmentInfo = params.readTerminalAttachmentInfo ? { readAttachmentInfo: params.readTerminalAttachmentInfo } : {};
  const removeAttachmentInfo = params.removeTerminalAttachmentInfo ?? removeDefaultTerminalAttachmentInfo;

  const liveness = await evaluateTerminalHostLivenessForRecovery(adapter, handle);
  if (liveness === 'inconclusive') throw new PreviousTerminalHostFenceError('host_probe_inconclusive');

  if (liveness === 'alive') {
    // Only a chat from an older version wrote this descriptor; the window of a terminal session is its runner.
    const closable = attachmentInfo.version === 2
      && await hasClaudeEndpointDescriptorForSession({ happyHomeDir, sessionId, attachmentId: attachmentInfo.attachmentId })
      && await params.proveExactSessionRunnerAbsent().catch(() => false);
    if (attachmentInfo.version !== 2 || !closable) throw new PreviousTerminalHostFenceError('previous_host_still_open');
    const disposition = await executeTerminalHostDisposition({
      happyHomeDir,
      sessionId,
      expectedAttachmentId: attachmentInfo.attachmentId,
      intent: { kind: 'destroy_owned_host', reason: 'unrecoverable_control_recovery' },
      adapter,
      ...readAttachmentInfo,
      removeAttachmentInfo,
      beforeDescriptorRetirement,
    }).catch(() => ({ status: 'parked' as const, reason: 'destroy_failed' as const }));
    if (disposition.status !== 'destroyed' || disposition.descriptorRetained) {
      throw new PreviousTerminalHostFenceError('previous_host_still_open');
    }
    await releaseArtifacts();
    return;
  }

  const disposition = await executeConfirmedDeadTerminalAttachmentRetirement({
    happyHomeDir,
    sessionId,
    expectedAttachmentInfo: attachmentInfo,
    ...readAttachmentInfo,
    removeAttachmentInfo,
    ...(attachmentInfo.version === 2 ? { beforeDescriptorRetirement } : {}),
  }).catch(() => ({ status: 'parked' as const, reason: 'destroy_failed' as const }));
  if (disposition.status !== 'retired') throw new PreviousTerminalHostFenceError('host_retirement_failed');
  await releaseArtifacts();
}
