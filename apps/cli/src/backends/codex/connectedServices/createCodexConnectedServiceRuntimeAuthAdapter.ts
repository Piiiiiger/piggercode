import type { ConnectedServiceCredentialRecordV1 } from '@piggercode/protocol';

import {
  buildCodexConnectedServiceRuntimeAuthApplyRequest,
} from './codexConnectedServiceRuntimeAuthContract';
import { verifyCodexConnectedServiceActiveAccount } from './verifyCodexConnectedServiceActiveAccount';
import {
  type CodexRateLimitResetCreditsFetch,
} from '../quota/codexRateLimitResetCreditsClient';
import type {
  ConnectedServiceProviderRuntimeAuthAdapter,
  ConnectedServiceRuntimeAuthAdapterResult,
  ConnectedServiceRuntimeAuthTargetInput,
} from '@/daemon/connectedServices/runtimeAuth/types';

function readRecord(value: unknown): Record<string, unknown> | null {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readSelectionRecord(input: ConnectedServiceRuntimeAuthTargetInput): Record<string, unknown> | null {
  return readRecord(input.selection);
}

function readCredentialRecord(input: ConnectedServiceRuntimeAuthTargetInput): ConnectedServiceCredentialRecordV1 | null {
  const selection = readSelectionRecord(input);
  const record = readRecord(selection?.record);
  return record as ConnectedServiceCredentialRecordV1 | null;
}

function readRuntimeApplyCallback(value: unknown): ((request: unknown) => Promise<unknown>) | null {
  return typeof value === 'function'
    ? async (request) => await value(request)
    : null;
}

function readForcedWorkspaceId(input: ConnectedServiceRuntimeAuthTargetInput): string | null {
  return readString(readSelectionRecord(input)?.forcedWorkspaceId);
}

function readDurabilityFailureReason(value: unknown): string | null {
  const durability = readRecord(value);
  if (durability?.persisted !== false) return null;
  return readString(durability.errorCode) ?? 'auth_store_persistence_failed_after_live_apply';
}

function readRuntimeApplyPartialStateResult(
  record: Record<string, unknown>,
  reason: string,
): ConnectedServiceRuntimeAuthAdapterResult {
  const activeAccountId = readString(record.activeAccountId);
  return {
    applied: false,
    partialState: 'runtime_auth_applied',
    reason,
    error: readString(record.error) ?? reason,
    appliedVia: 'direct_live_hot_auth',
    ...(activeAccountId ? { activeAccountId } : {}),
    ...(record.verification === undefined ? {} : { verification: record.verification }),
    ...(record.durability === undefined ? {} : { durability: record.durability }),
  };
}

function readRuntimeApplyResult(result: unknown): ConnectedServiceRuntimeAuthAdapterResult {
  const record = readRecord(result);
  if (record?.ok === true) {
    const durabilityFailureReason = readDurabilityFailureReason(record.durability);
    if (durabilityFailureReason) {
      return readRuntimeApplyPartialStateResult(record, durabilityFailureReason);
    }
    return {
      applied: true,
      appliedVia: readString(record.appliedVia) ?? 'direct_live_hot_auth',
      ...(record.activeAccountId === undefined ? {} : { activeAccountId: record.activeAccountId }),
      ...(record.verification === undefined ? {} : { verification: record.verification }),
      ...(record.durability === undefined ? {} : { durability: record.durability }),
      ...(record.quotaSnapshotRef === undefined ? {} : { quotaSnapshotRef: record.quotaSnapshotRef }),
    };
  }
  if (record?.ok === false) {
    const liveMutated = readString(record.appliedVia) === 'direct_live_hot_auth'
      && (readString(record.activeAccountId) !== null || record.partialState === 'runtime_auth_applied');
    if (liveMutated) {
      return readRuntimeApplyPartialStateResult(
        record,
        readString(record.errorCode) ?? readString(record.error) ?? 'live_hot_auth_partial',
      );
    }
    return {
      applied: false,
      reason: readString(record.errorCode) ?? readString(record.error) ?? 'live_hot_auth_failed',
      ...(record.error === undefined ? {} : { error: record.error }),
      ...(record.appliedVia === undefined ? {} : { appliedVia: record.appliedVia }),
      ...(record.activeAccountId === undefined ? {} : { activeAccountId: record.activeAccountId }),
      ...(record.durability === undefined ? {} : { durability: record.durability }),
    };
  }
  return { applied: false, reason: 'invalid_runtime_apply_response' };
}

export function createCodexConnectedServiceRuntimeAuthAdapter(deps: Readonly<{
  fetchRuntime?: CodexRateLimitResetCreditsFetch;
  resetCreditsUrl?: string;
}> = {}): ConnectedServiceProviderRuntimeAuthAdapter {
  return {
    async hotApply(input) {
      const record = readCredentialRecord(input);
      if (!record) {
        return {
          applied: false,
          reason: 'direct_live_hot_auth_ineligible',
          detailReason: 'missing_record',
        };
      }
      const runtimeApply = readRuntimeApplyCallback(readRecord(input.selection)?.applyConnectedServiceAuthGeneration);
      if (runtimeApply) {
        return readRuntimeApplyResult(await runtimeApply(buildCodexConnectedServiceRuntimeAuthApplyRequest({
          record,
          selection: readSelectionRecord(input),
          forcedWorkspaceId: readForcedWorkspaceId(input),
        })));
      }
      return {
        applied: false,
        reason: 'direct_live_hot_auth_unsupported',
      };
    },
    async recoverAfterRuntimeAuthSwitch() {
      return { recovered: false, reason: 'direct_live_hot_auth_required' };
    },
    async verifyActiveAccount(input) {
      return await verifyCodexConnectedServiceActiveAccount(input);
    },
  };
}
