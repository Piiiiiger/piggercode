import { readFile } from 'node:fs/promises';

import { resolveClaudeConnectedServiceRuntimeAuthSwitchPlan } from './claudeConnectedServiceRuntimeAuthSwitchPlan';
import { resolveClaudeSharedGroupHotApplyTarget } from './claudeSharedGroupHotApplyTarget';
import { materializeClaudeSharedGroupRuntimeAuth } from './materializeClaudeSharedGroupRuntimeAuth';
import { classifyClaudeCodeCredentialHealth } from './nativeAuth/claudeCodeCredentialHealth';
import {
  buildClaudeCodeCredentialPayload,
  computeClaudeCodeCredentialAccountProofFingerprint,
  resolveClaudeCodeCredentialsFilePath,
} from './nativeAuth/claudeCodeCredentialFile';
import type { ClaudeSubscriptionNativeAuthSelectionDescriptor } from './nativeAuth/materializeClaudeCodeNativeAuth';
import { verifyClaudeCodeNativeAuth } from './nativeAuth/verifyClaudeCodeNativeAuth';
import { readClaudeSubscriptionCredentialIdentity } from './nativeAuth/claudeSubscriptionCredentialIdentity';
import { readClaudeMaterializedOAuthAccountIdentity } from './resolveClaudeRuntimeProviderAccountIdentity';
import { verifyClaudeSharedGroupGenerationApplication } from './verifyClaudeSharedGroupGenerationApplication';
import type {
  ConnectedServiceProviderRuntimeAuthAdapter,
  ConnectedServiceRuntimeAuthTargetInput,
} from '@/daemon/connectedServices/runtimeAuth/types';
import type { ConnectedServiceCredentialRecordV1 } from '@piggercode/protocol';

function readRecord(value: unknown): Record<string, unknown> | null {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readCredentialRecord(input: Readonly<{ selection?: unknown }>): ConnectedServiceCredentialRecordV1 | null {
  const selection = readRecord(input.selection);
  const record = readRecord(selection?.record);
  return record as ConnectedServiceCredentialRecordV1 | null;
}

function readClaudeConfigDir(input: ConnectedServiceRuntimeAuthTargetInput): string | null {
  const selection = readRecord(input.selection);
  const env = readRecord(selection?.targetMaterializedEnv)
    ?? readRecord(selection?.materializedEnv)
    ?? readRecord(selection?.env);
  return readString(env?.CLAUDE_CONFIG_DIR);
}

async function materializedCredentialMatchesRecord(params: Readonly<{
  record: ConnectedServiceCredentialRecordV1;
  claudeConfigDir: string;
}>): Promise<boolean> {
  const built = buildClaudeCodeCredentialPayload(params.record);
  if (built.status !== 'ok') return false;
  try {
    const raw = JSON.parse(await readFile(resolveClaudeCodeCredentialsFilePath(params.claudeConfigDir), 'utf8')) as unknown;
    const actual = computeClaudeCodeCredentialAccountProofFingerprint(raw);
    const expected = computeClaudeCodeCredentialAccountProofFingerprint(built.payload);
    if (actual === null || actual !== expected) return false;
    const recordIdentity = readClaudeSubscriptionCredentialIdentity(params.record);
    const materializedIdentity = await readClaudeMaterializedOAuthAccountIdentity(params.claudeConfigDir);
    return recordIdentity?.providerAccountId === materializedIdentity.providerAccountId
      && recordIdentity?.providerOrganizationId === materializedIdentity.providerOrganizationId;
  } catch {
    return false;
  }
}

function buildSharedGroupVerification(params: Readonly<{
  record: ConnectedServiceCredentialRecordV1;
  selectionDescriptor: ClaudeSubscriptionNativeAuthSelectionDescriptor;
  materializedIdentity?: Readonly<{
    providerAccountId: string | null;
    providerEmail: string | null;
  }> | null;
}>) {
  if (params.selectionDescriptor.kind !== 'group') return null;
  const recordIdentity = readClaudeSubscriptionCredentialIdentity(params.record);
  return {
    status: 'weakly_verified' as const,
    providerAccountId: params.materializedIdentity?.providerAccountId
      ?? recordIdentity?.providerAccountId
      ?? null,
    activeAccountId: params.materializedIdentity?.providerEmail
      ?? recordIdentity?.providerEmail
      ?? null,
    sharedAuthSurfaceId: params.selectionDescriptor.groupId,
    proofStrength: 'weak' as const,
    source: 'shared_group_auth_surface',
    reason: 'claude_shared_group_auth_surface_rewritten',
  };
}

export function createClaudeConnectedServiceRuntimeAuthAdapter(): ConnectedServiceProviderRuntimeAuthAdapter {
  return {
    async hotApply(input) {
      const target = resolveClaudeSharedGroupHotApplyTarget(input.selection);
      if (!target) {
        return { applied: false, reason: 'hot_apply_unsupported', recovery: 'restart_rematerialize' };
      }
      const materialized = await materializeClaudeSharedGroupRuntimeAuth({
        ...target,
        ...(input.validateCurrentBeforeMutation
          ? { validateCurrentBeforeMutation: input.validateCurrentBeforeMutation }
          : {}),
      });
      const blockingDiagnostics = materialized.diagnostics.filter((diagnostic) => diagnostic.severity === 'blocking');
      if (blockingDiagnostics.length > 0 || materialized.status !== 'materialized') {
        const superseded = blockingDiagnostics[0]?.code === 'claude_shared_group_generation_superseded';
        return {
          applied: false,
          ...('authoritativeTarget' in materialized && materialized.authoritativeTarget
            ? {
                status: 'superseded_after_apply',
                activeProfileId: materialized.authoritativeTarget.profileId,
                generation: materialized.authoritativeTarget.generation,
                credentialRevision: materialized.authoritativeTarget.credentialRevision,
              }
            : {}),
          reason: blockingDiagnostics[0]?.code ?? 'claude_shared_group_auth_surface_materialization_failed',
          recovery: superseded ? 'none' : 'restart_resume',
          diagnostics: materialized.diagnostics,
        };
      }
      return {
        applied: true,
        reason: 'claude_shared_group_auth_surface_rewritten',
        targetMaterializedRoot: target.metadata.runtimeMaterializedRoot,
        targetMaterializedEnv: {
          CLAUDE_CONFIG_DIR: target.metadata.runtimeClaudeConfigDir,
        },
        verification: buildSharedGroupVerification({
          record: target.record,
          selectionDescriptor: target.selectionDescriptor,
        }),
      };
    },
    async recoverAfterRuntimeAuthSwitch(input) {
      const record = readCredentialRecord(input);
      return {
        recovered: false,
        recovery: 'restart_rematerialize',
        ...(record ? { plan: resolveClaudeConnectedServiceRuntimeAuthSwitchPlan(record) } : {}),
      };
    },
    async verifyActiveAccount(input) {
      const record = readCredentialRecord(input);
      if (!record) {
        return {
          status: 'unavailable',
          retryable: true,
          reason: 'missing_connected_service_record',
        };
      }
      if (record.serviceId !== 'claude-subscription') {
        return {
          status: 'verified',
          providerAccountId: record.kind === 'token' ? record.token.providerAccountId : record.oauth.providerAccountId,
          reason: 'claude_key_materialized',
        };
      }
      const recordHealth = classifyClaudeCodeCredentialHealth(record);
      if (recordHealth.status !== 'ok') {
        return {
          status: 'unavailable',
          retryable: false,
          reason: recordHealth.status,
          errorClassification: {
            missingScopes: [...recordHealth.missingScopes],
          },
        };
      }
      const claudeConfigDir = readClaudeConfigDir(input);
      if (!claudeConfigDir) {
        return {
          status: 'unavailable',
          retryable: false,
          reason: 'missing_materialized_claude_config_dir',
          errorClassification: {
            missingScopes: [],
          },
        };
      }
      const nativeAuth = await verifyClaudeCodeNativeAuth({ claudeConfigDir });
      if (nativeAuth.status !== 'ok') {
        return {
          status: 'unavailable',
          // An expired materialized credential is recoverable via a fresh credential
          // refresh + rematerialize; shape/scope defects are not.
          retryable: nativeAuth.status === 'expired',
          reason: nativeAuth.status,
          errorClassification: {
            missingScopes: [...nativeAuth.missingScopes],
          },
        };
      }
      const target = resolveClaudeSharedGroupHotApplyTarget(input.selection);
      if (target && await materializedCredentialMatchesRecord({ record, claudeConfigDir })) {
        const proof = await verifyClaudeSharedGroupGenerationApplication({
          serviceId: 'claude-subscription',
          groupId: target.selectionDescriptor.groupId,
          profileId: target.selectionDescriptor.activeProfileId,
          generation: target.selectionDescriptor.generation,
          credentialRevision: target.credentialRevision,
          environmentVariables: { CLAUDE_CONFIG_DIR: claudeConfigDir },
        });
        if (proof.status === 'verified') {
          const recordIdentity = readClaudeSubscriptionCredentialIdentity(record);
          return {
            ...proof,
            proofStrength: 'exact' as const,
            providerAccountId: recordIdentity?.providerAccountId ?? null,
            activeAccountId: recordIdentity?.providerEmail ?? null,
          };
        }
      }
      return {
        status: 'unavailable',
        retryable: true,
        reason: 'claude_code_runtime_account_adoption_unproven',
        errorClassification: {
          missingScopes: [],
        },
      };
    },
  };
}
