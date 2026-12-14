import { homedir } from 'node:os';
import { join } from 'node:path';

import { AGY_DEFAULT_ACCOUNT_ID, coerceAuditDiscussionSettingsV1, type AuditAgentId } from '@piggercode/protocol';
import { prepareExecutionRunConnectedServices } from '@/agent/executionRuns/runtime/prepareExecutionRunConnectedServices';
import { runEphemeralExecutionRunTextPrompt } from '@/agent/executionRuns/runtime/runEphemeralExecutionRunTextPrompt';
import { isAgyHomeAdopted, resolveAgyAccountsDir } from '@/backends/agy/accounts/agyHomeAdoption';
import { createAgyAccountUsageOwner } from '@/backends/agy/accounts/agyAccountUsageOwner';
import { PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR } from '@/backends/agy/executionRuns/agyExecutionRunIsolation';
import { configuration } from '@/configuration';
import type { Credentials } from '@/persistence';
import { resolveProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';

import type { AuditRoundExecutor } from './AuditDiscussionService';
import {
  createAuditRoundExecutor,
  type AuditAccountCandidate,
  type AuditAccountLeaseAdapter,
  type AuditPrimaryModelInfo,
} from './auditModelRouting';

export function createAuditProductionRoundExecutor(params: Readonly<{
  cwd: string;
  credentials: Credentials | null;
  primaryAgentId: AuditAgentId;
  getAccountSettings: () => Readonly<Record<string, unknown>> | null;
  getPrimaryModelInfo: () => AuditPrimaryModelInfo;
}>): AuditRoundExecutor {
  const agyAccountsDir = resolveAgyAccountsDir();
  const agyUsageOwner = createAgyAccountUsageOwner({
    storePath: join(configuration.activeServerDir, 'agy-account-usage.json'),
    defaultHomeDir: homedir(),
    accountsDir: agyAccountsDir,
    isAgyInstalled: () => resolveProviderCliLaunchSpec('agy', { processEnv: process.env }) !== null,
    isHomeAdopted: () => isAgyHomeAdopted(agyAccountsDir),
    // Passive read only — never launch background tmux probes during audit scheduling.
    probe: async () => null,
  });

  const leaseAdapter: AuditAccountLeaseAdapter = {
    listCandidates: async (agentId) => {
      if (agentId === 'agy') {
        const accounts = await agyUsageOwner.read().catch(() => []);
        const candidates: AuditAccountCandidate[] = accounts.map((acct) => {
          const meterPcts = acct.meters
            .map((m) =>
              typeof m.remainingFraction === 'number' && Number.isFinite(m.remainingFraction)
                ? Math.max(0, Math.min(100, m.remainingFraction * 100))
                : null,
            )
            .filter((n): n is number => n !== null);
          const lowestRemainingPercent = meterPcts.length > 0 ? Math.min(...meterPcts) : null;
          return {
            accountId: acct.accountId,
            lowestRemainingPercent,
          };
        });

        // If primary is `agy` and multiple accounts exist, prefer non-default accounts first to avoid shared refresh contention.
        if (params.primaryAgentId === 'agy' && candidates.length > 1) {
          return [
            ...candidates.filter((c) => c.accountId !== AGY_DEFAULT_ACCOUNT_ID),
            ...candidates.filter((c) => c.accountId === AGY_DEFAULT_ACCOUNT_ID),
          ];
        }
        return candidates;
      }

      return [{ accountId: 'default', lowestRemainingPercent: null }];
    },

    acquireLease: async ({ agentId, preferredAccountId, sessionId }) => {
      if (agentId === 'agy') {
        const accounts = await agyUsageOwner.read().catch(() => []);
        const chosen =
          (preferredAccountId ? accounts.find((a) => a.accountId === preferredAccountId) : null)
          ?? accounts[0]
          ?? null;
        const accountId = chosen?.accountId ?? preferredAccountId ?? AGY_DEFAULT_ACCOUNT_ID;
        const meterPcts = (chosen?.meters ?? [])
          .map((m) =>
            typeof m.remainingFraction === 'number' && Number.isFinite(m.remainingFraction)
              ? Math.max(0, Math.min(100, m.remainingFraction * 100))
              : null,
          )
          .filter((n): n is number => n !== null);
        const lowestRemainingPercent = meterPcts.length > 0 ? Math.min(...meterPcts) : null;
        const env =
          accountId !== AGY_DEFAULT_ACCOUNT_ID
            ? { [PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR]: join(agyAccountsDir, accountId) }
            : undefined;

        return {
          accountId,
          lowestRemainingPercent,
          ...(env ? { env } : {}),
          release: async () => undefined,
        };
      }

      // Codex and Claude auditors run on a PiggerCode account, never the machine's own CLI login: when none can
      // run this one, the lease fails and the auditor is reported unavailable with the reason.
      const prepared = await prepareExecutionRunConnectedServices({
        backendTarget: { kind: 'builtInAgent', agentId },
        credentials: params.credentials,
        cwd: params.cwd,
        sessionId,
      });
      if (!prepared) {
        throw new Error(`No PiggerCode account can run the ${agentId} auditor.`);
      }

      const bindingEntries = Object.values(prepared.selection.bindingsByServiceId);
      const connectedEntry = bindingEntries.find((b) => b.source === 'connected');
      const accountId =
        connectedEntry && connectedEntry.source === 'connected'
          ? connectedEntry.selection === 'group'
            ? `group:${connectedEntry.groupId}`
            : `profile:${connectedEntry.profileId}`
          : 'connected';

      return {
        accountId,
        lowestRemainingPercent: null,
        env: prepared.env,
        release: prepared.cleanup,
      };
    },
  };

  return createAuditRoundExecutor({
    getSettings: () =>
      coerceAuditDiscussionSettingsV1(params.getAccountSettings()?.auditDiscussionSettingsV1),
    getPrimaryModelInfo: params.getPrimaryModelInfo,
    leaseAdapter,
    runPrompt: async (runParams) =>
      await runEphemeralExecutionRunTextPrompt({
        cwd: params.cwd,
        sessionId: runParams.sessionId,
        backendId: runParams.agentId,
        backendTarget: { kind: 'builtInAgent', agentId: runParams.agentId },
        ...(runParams.modelId ? { modelId: runParams.modelId } : {}),
        ...(runParams.sessionConfigOptionOverrides
          ? { sessionConfigOptionOverrides: runParams.sessionConfigOptionOverrides }
          : {}),
        accountSettings: params.getAccountSettings(),
        ...(runParams.connectedServicesEnv
          ? { connectedServicesEnv: runParams.connectedServicesEnv }
          : {}),
        permissionMode: 'read-only',
        intent: 'audit',
        prompt: runParams.prompt,
        signal: runParams.signal,
      }),
  });
}
