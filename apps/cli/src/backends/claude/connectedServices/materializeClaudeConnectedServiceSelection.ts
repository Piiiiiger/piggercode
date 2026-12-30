import { join } from 'node:path';

import { providerCliOverrideEnvKey } from '@piggercode/cli-common/providers';
import type { AccountSettings, ConnectedServiceCredentialRecordV1 } from '@piggercode/protocol';

import { isConnectedServiceAccountHome } from '@/daemon/connectedServices/homes/isConnectedServiceAccountHome';
import type { ConnectedServicesMaterializationDiagnostic } from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import type { ConnectedServicesProviderMaterializerInput } from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import type { ConnectedServiceResolvedSelection } from '@/daemon/connectedServices/materialize/materializeConnectedServicesForSpawn';
import { withConnectedServiceStateSharingDestinationLock } from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingLock';

import { resolveConfiguredClaudeConfigDir } from '@/backends/claude/utils/resolveConfiguredClaudeConfigDir';
import type { ClaudeConnectedServiceId } from './claudeConnectedServiceIds';
import { reconcileClaudeKeyAccountRootConfigFile } from './claudeRootConfig';
import { materializeClaudeKeyAuth } from './materializeClaudeKeyAuth';
import {
  materializeClaudeSubscriptionNativeAuthHome,
  type ClaudeSubscriptionNativeAuthIdentityDiagnostic,
  type ClaudeSubscriptionNativeAuthSelectionDescriptor,
} from './nativeAuth/materializeClaudeCodeNativeAuth';
import { requireClaudeForThirdPartyAccount } from './requireClaudeForThirdPartyAccount';
import { resolveClaudeConnectedServiceStableConfigDir } from './resolveClaudeConnectedServiceStableAuthDir';
import { syncClaudeConnectedServiceHome } from './syncClaudeConnectedServiceHome';

export type ClaudeConnectedServiceSelectionMaterialization = Readonly<{
  env: Record<string, string>;
  targetMaterializedRoot: string;
  diagnostics: readonly ConnectedServicesMaterializationDiagnostic[];
  identityDiagnostic?: ClaudeSubscriptionNativeAuthIdentityDiagnostic;
}>;

/**
 * An account's settings are made from the user's own Claude, never from a folder PiggerCode keeps for an account:
 * that one holds a copy, or what an earlier version left there. The environment names one when the daemon was
 * started inside a session.
 */
async function resolveClaudeConfigurationSourceEnv(params: Readonly<{
  activeServerDir: string;
  processEnv: NodeJS.ProcessEnv;
}>): Promise<NodeJS.ProcessEnv> {
  if (!await isConnectedServiceAccountHome({
    activeServerDir: params.activeServerDir,
    path: resolveConfiguredClaudeConfigDir({ env: params.processEnv }),
  })) return params.processEnv;
  const sourceEnv = { ...params.processEnv };
  delete sourceEnv.CLAUDE_CONFIG_DIR;
  delete sourceEnv.PIGGERCODE_CLAUDE_CONFIG_DIR;
  return sourceEnv;
}

export function buildClaudeSubscriptionNativeAuthSelectionDescriptor(params: Readonly<{
  fallbackProfileId: string;
  selection: ConnectedServiceResolvedSelection | null | undefined;
}>): ClaudeSubscriptionNativeAuthSelectionDescriptor {
  if (params.selection?.kind === 'group') {
    return {
      kind: 'group',
      serviceId: 'claude-subscription',
      groupId: params.selection.groupId,
      activeProfileId: params.selection.activeProfileId,
      fallbackProfileId: params.selection.fallbackProfileId,
      generation: params.selection.generation,
      credentialRevision: params.selection.credentialRevision ?? null,
    };
  }
  return {
    kind: 'profile',
    serviceId: 'claude-subscription',
    profileId: params.selection?.kind === 'profile' ? params.selection.profileId : params.fallbackProfileId,
  };
}

function hasBlockingDiagnostics(diagnostics: readonly ConnectedServicesMaterializationDiagnostic[]): boolean {
  return diagnostics.some((diagnostic) => diagnostic.severity === 'blocking');
}

function dedupeDiagnostics<T extends Readonly<{
  code: string;
  serviceId?: string;
  reason?: string;
  entryName?: string;
}>>(diagnostics: readonly T[]): T[] {
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const diagnostic of diagnostics) {
    const key = [
      diagnostic.code,
      diagnostic.serviceId ?? '',
      diagnostic.reason ?? '',
      diagnostic.entryName ?? '',
    ].join('\0');
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(diagnostic);
  }
  return deduped;
}

export async function materializeClaudeConnectedServiceSelection(params: Readonly<{
  activeServerDir: string;
  probeConfigDir?: string;
  serviceId: ClaudeConnectedServiceId;
  record: ConnectedServiceCredentialRecordV1;
  fallbackProfileId: string;
  selection?: ConnectedServiceResolvedSelection | null | undefined;
  processEnv: NodeJS.ProcessEnv;
  accountSettings?: AccountSettings | Readonly<Record<string, unknown>> | null;
  sessionDirectory?: string | null;
  vendorResumeId?: string | null;
  candidatePersistedSessionFile?: string | null;
  sessionStateMode?: 'existing';
  validateGroupMutationCurrentness?: ConnectedServicesProviderMaterializerInput['validateGroupMutationCurrentness'];
}>): Promise<ClaudeConnectedServiceSelectionMaterialization | null> {
  const claudeConfigDir = params.probeConfigDir ?? resolveClaudeConnectedServiceStableConfigDir({
    activeServerDir: params.activeServerDir,
    serviceId: params.serviceId,
    fallbackProfileId: params.fallbackProfileId,
    selection: params.selection ?? null,
  });
  if (!claudeConfigDir) return null;
  const configurationSourceEnv = await resolveClaudeConfigurationSourceEnv(params);

  if (params.serviceId === 'claude-subscription') {
    const selectionDescriptor = buildClaudeSubscriptionNativeAuthSelectionDescriptor({
      fallbackProfileId: params.fallbackProfileId,
      selection: params.selection ?? null,
    });
    let groupSourceEnv: NodeJS.ProcessEnv | null = null;
    let groupSourceDiagnostics: readonly ConnectedServicesMaterializationDiagnostic[] = [];
    if (selectionDescriptor.kind === 'group' && !params.probeConfigDir) {
      const profileClaudeConfigDir = resolveClaudeConnectedServiceStableConfigDir({
        activeServerDir: params.activeServerDir,
        serviceId: params.serviceId,
        fallbackProfileId: selectionDescriptor.activeProfileId,
        selection: {
          kind: 'profile',
          serviceId: 'claude-subscription',
          profileId: selectionDescriptor.activeProfileId,
          record: params.record,
        },
      });
      if (profileClaudeConfigDir) {
        const canonicalProfileSelectionDescriptor = {
          kind: 'profile' as const,
          serviceId: 'claude-subscription' as const,
          profileId: selectionDescriptor.activeProfileId,
        };
        const canonicalProfileMaterialized = await materializeClaudeSubscriptionNativeAuthHome({
          record: params.record,
          targetClaudeConfigDir: profileClaudeConfigDir,
          sourceEnv: configurationSourceEnv,
          accountSettings: params.accountSettings ?? null,
          sessionDirectory: params.sessionDirectory ?? null,
          vendorResumeId: params.vendorResumeId ?? null,
          candidatePersistedSessionFile: params.candidatePersistedSessionFile ?? null,
          sessionStateMode: params.sessionStateMode,
          selectionDescriptor: canonicalProfileSelectionDescriptor,
          validateGroupMutationCurrentness: params.validateGroupMutationCurrentness,
        });
        groupSourceDiagnostics = canonicalProfileMaterialized.diagnostics;
        if (
          canonicalProfileMaterialized.status === 'diagnostic'
          || hasBlockingDiagnostics(canonicalProfileMaterialized.diagnostics)
        ) {
          return {
            env: { CLAUDE_CONFIG_DIR: claudeConfigDir },
            targetMaterializedRoot: claudeConfigDir,
            diagnostics: canonicalProfileMaterialized.diagnostics,
            identityDiagnostic: canonicalProfileMaterialized.identityDiagnostic,
          };
        }
        groupSourceEnv = {
          ...params.processEnv,
          ...canonicalProfileMaterialized.env,
        };
      }
    }
    const materialized = await materializeClaudeSubscriptionNativeAuthHome({
      record: params.record,
      targetClaudeConfigDir: claudeConfigDir,
      sourceEnv: groupSourceEnv ?? configurationSourceEnv,
      accountSettings: params.accountSettings ?? null,
      sessionDirectory: params.sessionDirectory ?? null,
      vendorResumeId: params.vendorResumeId ?? null,
      candidatePersistedSessionFile: params.candidatePersistedSessionFile ?? null,
      sessionStateMode: params.sessionStateMode,
      selectionDescriptor,
      validateGroupMutationCurrentness: params.validateGroupMutationCurrentness,
    });
    return {
      env: materialized.env,
      targetMaterializedRoot: claudeConfigDir,
      diagnostics: dedupeDiagnostics([...groupSourceDiagnostics, ...materialized.diagnostics]),
      identityDiagnostic: materialized.identityDiagnostic,
    };
  }

  // Before anything holds the key.
  const program = params.record.kind === 'token' && params.record.token.endpoint
    ? await requireClaudeForThirdPartyAccount(params.processEnv)
    : null;
  const env = {
    ...materializeClaudeKeyAuth({ record: params.record }),
    ...(program ? { [providerCliOverrideEnvKey('claude')]: program } : {}),
  };
  const { diagnostics } = await withConnectedServiceStateSharingDestinationLock(claudeConfigDir, async () => {
    const synced = await syncClaudeConnectedServiceHome({
      sourceEnv: configurationSourceEnv,
      targetDir: claudeConfigDir,
      accountEnvNames: Object.keys(env),
      accountSettings: params.accountSettings ?? null,
      sessionDirectory: params.sessionDirectory ?? null,
      sessionStateMode: params.sessionStateMode,
      destinationLockAlreadyHeld: true,
    });
    await reconcileClaudeKeyAccountRootConfigFile({
      path: join(claudeConfigDir, '.claude.json'),
      keyToAccept: env.ANTHROPIC_API_KEY ?? null,
    });
    return synced;
  }, { providerId: 'claude' });
  return {
    env: {
      ...env,
      CLAUDE_CONFIG_DIR: claudeConfigDir,
    },
    targetMaterializedRoot: claudeConfigDir,
    diagnostics,
  };
}
