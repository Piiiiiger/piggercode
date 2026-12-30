import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import type { ExecutionRunState } from '@/agent/executionRuns/runtime/executionRunTypes';
import type { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { resumeBackendControllerForResumableRun, type ResumedExecutionRunBackend } from '@/agent/executionRuns/runtime/resumeBackendController';
import type { ACPProvider } from '@/api/session/sessionMessageTypes';
import type { AcpSendFn } from '@/agent/acp/bridge/acpSessionForwarding';
import type { StreamedTranscriptWriterSession } from '@/api/session/streamedTranscriptWriter';

export async function ensureExecutionRun(args: Readonly<{
  runId: string;
  params: Readonly<{ resume?: boolean }>;
  runs: Map<string, ExecutionRunState>;
  controllers: Map<string, ExecutionRunBackendController>;
  budgetRegistry: ExecutionBudgetRegistry | null;
  /** Async backend factory owning launch rehydration; see resumeBackendControllerForResumableRun. */
  createBackend: () => Promise<ResumedExecutionRunBackend>;
  isSessionClosing?: () => boolean;
  sendAcp: AcpSendFn;
  parentProvider: ACPProvider;
  streamedTranscriptSession: StreamedTranscriptWriterSession | null;
  getNowMs: () => number;
  writeActivityMarker: (runId: string, nowMs: number, opts?: Readonly<{ force?: boolean; resumed?: boolean }>) => Promise<void>;
  admitRuntimeActivity: (runId: string) => Promise<void>;
  rollbackRuntimeActivityAfterFailedAdmission: (reason: string) => Promise<void>;
  terminalRuntimeActivityAfterFailedAdmission: (runId: string, reason: string) => Promise<void>;
  onPublicStateUpdated?: (runId: string) => void;
}>): Promise<{ ok: boolean; errorCode?: string; error?: string }> {
  const run = args.runs.get(args.runId);
  if (!run) return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };

  const wantsResume = args.params.resume === true;
  const ctrl = args.controllers.get(args.runId) ?? null;
  if (run.status === 'running' && ctrl) return { ok: true };

  if (!wantsResume) return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
  if (run.retentionPolicy !== 'resumable') return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not resumable' };

  const resumed = await resumeBackendControllerForResumableRun({
    runId: args.runId,
    run,
    runs: args.runs,
    controllers: args.controllers,
    budgetRegistry: args.budgetRegistry,
    createBackend: args.createBackend,
    isSessionClosing: args.isSessionClosing,
    sendAcp: args.sendAcp,
    parentProvider: args.parentProvider,
    streamedTranscriptSession: args.streamedTranscriptSession,
    writeActivityMarker: args.writeActivityMarker,
    getNowMs: args.getNowMs,
    admitRuntimeActivity: args.admitRuntimeActivity,
    rollbackRuntimeActivityAfterFailedAdmission: args.rollbackRuntimeActivityAfterFailedAdmission,
    terminalRuntimeActivityAfterFailedAdmission: args.terminalRuntimeActivityAfterFailedAdmission,
    ...(args.onPublicStateUpdated ? { onPublicStateUpdated: args.onPublicStateUpdated } : {}),
    requireReplayCapture: run.runClass === 'long_lived',
    onModelOutput: () => {
      void args.writeActivityMarker(args.runId, args.getNowMs());
    },
  });
  if (!resumed.ok) return resumed;
  return { ok: true };
}
