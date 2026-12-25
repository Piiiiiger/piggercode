import { settleSpawnSessionNonce, type SpawnSessionNonceResolution } from '@piggercode/protocol';

import {
  SPAWN_SESSION_ERROR_CODES,
  type SpawnSessionErrorCode,
  type SpawnSessionOptions,
  type SpawnSessionResult,
} from '@/rpc/handlers/registerSessionHandlers';

import { startAutomationLeaseHeartbeat } from './automationLeaseHeartbeat';
import { runAutomationSpawn } from './automationRunSpawn';
import { parseAutomationTemplateExecution, type AutomationTemplateEncryption } from './automationTemplateExecution';
import { logAutomationWarn } from './automationTelemetry';
import type { AutomationClaimRunResponse } from './automationTypes';

export type ClaimableRunPayload = Readonly<{
  run: NonNullable<AutomationClaimRunResponse['run']>;
  automation: NonNullable<AutomationClaimRunResponse['automation']>;
}>;

const START_OUTCOME_POLL_INTERVAL_MS = 250;

const EXISTING_SESSION_MACHINE_UNAVAILABLE_ERROR_CODES = new Set<SpawnSessionErrorCode>([
  'CHILD_EXITED_BEFORE_WEBHOOK',
  'SESSION_WEBHOOK_TIMEOUT',
  'SPAWN_FAILED',
]);

function normalizeRunFailure(params: {
  targetType: 'new_session' | 'existing_session';
  errorCode: SpawnSessionErrorCode;
  errorMessage: string;
}): { errorCode: string; errorMessage: string } {
  if (
    params.targetType === 'existing_session'
    && EXISTING_SESSION_MACHINE_UNAVAILABLE_ERROR_CODES.has(params.errorCode)
  ) {
    return {
      errorCode: 'existing_session_unavailable_on_machine',
      errorMessage: `Existing-session automation could not run on this machine: ${params.errorMessage}`,
    };
  }

  return {
    errorCode: params.errorCode,
    errorMessage: params.errorMessage,
  };
}

/**
 * How the start behind an accepted answer ended. The daemon answers as soon as it has launched the
 * terminal; the start can still fail after that, and its first message with it.
 *
 * It waits for the start named in the answer, which may be one somebody else asked for. An answer that
 * names none says the session was already running.
 */
async function awaitStartOutcome(
  accepted: SpawnSessionResult,
  resolveSpawnSessionByNonce: (spawnNonce: string) => Promise<SpawnSessionNonceResolution>,
): Promise<SpawnSessionResult> {
  if (accepted.type !== 'success' || !accepted.spawnNonce) return accepted;
  const outcome = await settleSpawnSessionNonce({
    spawnNonce: accepted.spawnNonce,
    resolve: resolveSpawnSessionByNonce,
    // The daemon's own start limit ends every start. A shorter one here would report a slow start as
    // failed while it goes on and delivers the prompt.
    timeoutMs: null,
    // Asked inside the daemon itself: a start it does not know is gone, not late.
    notFoundGraceMs: 0,
    pollIntervalMs: START_OUTCOME_POLL_INTERVAL_MS,
  });
  if (outcome.status === 'success') return { type: 'success', sessionId: outcome.sessionId };
  if (outcome.status === 'error') {
    return { type: 'error', errorCode: outcome.errorCode, errorMessage: outcome.errorMessage };
  }
  return {
    type: 'error',
    errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
    errorMessage: 'The outcome of the session start is no longer known.',
  };
}

export async function executeClaimedRun(params: {
  machineId: string;
  claimClient: {
    startRun: (params: { runId: string; machineId: string }) => Promise<void>;
    heartbeatRun: (params: {
      runId: string;
      machineId: string;
      leaseDurationMs: number;
    }) => Promise<void>;
    succeedRun: (params: {
      runId: string;
      machineId: string;
      producedSessionId?: string | null;
      summaryCiphertext?: string | null;
    }) => Promise<void>;
    failRun: (params: {
      runId: string;
      machineId: string;
      errorCode: string;
      errorMessage: string;
    }) => Promise<void>;
  };
  spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
  resolveSpawnSessionByNonce: (spawnNonce: string) => Promise<SpawnSessionNonceResolution>;
  heartbeatMs: number;
  leaseDurationMs: number;
  encryption?: AutomationTemplateEncryption;
  claimed: ClaimableRunPayload;
}): Promise<void> {
  const {
    machineId,
    claimClient,
    spawnSession,
    resolveSpawnSessionByNonce,
    heartbeatMs,
    leaseDurationMs,
    encryption,
    claimed,
  } = params;

  await claimClient.startRun({ runId: claimed.run.id, machineId });

  const heartbeat = startAutomationLeaseHeartbeat({
    heartbeatMs,
    onHeartbeat: async () => {
      await claimClient.heartbeatRun({
        runId: claimed.run.id,
        machineId,
        leaseDurationMs,
      });
    },
    onError: (error) => {
      logAutomationWarn('Lease heartbeat failed', error, {
        runId: claimed.run.id,
        automationId: claimed.automation.id,
      });
    },
  });

  try {
    const parsedTemplate = parseAutomationTemplateExecution({
      run: {
        id: claimed.run.id,
        automationId: claimed.run.automationId,
      },
      automation: {
        id: claimed.automation.id,
        name: claimed.automation.name,
        enabled: claimed.automation.enabled,
        targetType: claimed.automation.targetType,
        templateCiphertext: claimed.automation.templateCiphertext,
      },
    }, encryption);

    if (!parsedTemplate.ok) {
      await claimClient.failRun({
        runId: claimed.run.id,
        machineId,
        errorCode: 'invalid_template',
        errorMessage: parsedTemplate.error,
      });
      return;
    }

    const template = parsedTemplate.value;
    const accepted = await runAutomationSpawn({
      spawnSession,
      runId: claimed.run.id,
      ...(typeof template.prompt === 'string' ? { firstInputText: template.prompt } : {}),
      template,
    });
    const spawnResult = await awaitStartOutcome(accepted, resolveSpawnSessionByNonce);

    if (spawnResult.type === 'success') {
      await claimClient.succeedRun({
        runId: claimed.run.id,
        machineId,
        producedSessionId: spawnResult.sessionId,
      });
      return;
    }

    if (spawnResult.type === 'requestToApproveDirectoryCreation') {
      await claimClient.failRun({
        runId: claimed.run.id,
        machineId,
        errorCode: 'directory_approval_required',
        errorMessage: `Directory creation requires approval: ${spawnResult.directory}`,
      });
      return;
    }

    const normalizedFailure = normalizeRunFailure({
      targetType: template.targetType,
      errorCode: spawnResult.errorCode,
      errorMessage: spawnResult.errorMessage,
    });
    await claimClient.failRun({
      runId: claimed.run.id,
      machineId,
      errorCode: normalizedFailure.errorCode,
      errorMessage: normalizedFailure.errorMessage,
    });
  } catch (error) {
    await claimClient.failRun({
      runId: claimed.run.id,
      machineId,
      errorCode: 'unexpected_error',
      errorMessage: error instanceof Error ? error.message : String(error),
    }).catch((innerError) => {
      logAutomationWarn('Failed to record automation run failure', innerError, {
        runId: claimed.run.id,
        automationId: claimed.automation.id,
      });
    });
  } finally {
    heartbeat.stop();
  }
}
