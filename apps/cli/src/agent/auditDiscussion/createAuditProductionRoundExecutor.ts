import { join } from 'node:path';

import {
  AGY_DEFAULT_ACCOUNT_ID,
  coerceAuditDiscussionSettingsV1,
  resolveAgyRelevantMeterIds,
  type AuditAgentId,
} from '@piggercode/protocol';
import { prepareExecutionRunConnectedServices } from '@/agent/executionRuns/runtime/prepareExecutionRunConnectedServices';
import { runEphemeralExecutionRunTextPrompt } from '@/agent/executionRuns/runtime/runEphemeralExecutionRunTextPrompt';
import { AGY_LOGIN_MODELS_MAX_AGE_MS } from '@/backends/agy/accounts/agyLoginModels';
import { agyMachineAccounts } from '@/backends/agy/accounts/agyMachineAccounts';
import { PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR } from '@/backends/agy/executionRuns/agyExecutionRunIsolation';
import type { Credentials } from '@/persistence';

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
  // agy's models have separate limits (Gemini, Argon, third-party): a login is judged by the limits of the model an
  // audit would run (`resolveAgyRelevantMeterIds`), and listed while any of its model groups has quota left.
  type AgyMeters = ReadonlyArray<Readonly<{ meterId: string; remainingFraction: number }>>;
  const remainingPercentForAgyModel = (meters: AgyMeters, modelId: string | null): number | null => {
    const relevant = new Set(resolveAgyRelevantMeterIds(modelId));
    const pcts = meters
      .filter((m) => relevant.has(m.meterId) && Number.isFinite(m.remainingFraction))
      .map((m) => Math.max(0, Math.min(100, m.remainingFraction * 100)));
    return pcts.length > 0 ? Math.min(...pcts) : null;
  };
  const bestAgyGroupRemainingPercent = (meters: AgyMeters): number | null => {
    const groups = [null, 'claude'].map((model) => remainingPercentForAgyModel(meters, model));
    const known = groups.filter((n): n is number => n !== null);
    return known.length > 0 ? Math.max(...known) : null;
  };

  // Only what is known of the logins' limits is read here: an audit starts no agy to renew them.
  const { accountsDir: agyAccountsDir, usage: agyUsage, models: agyModels } = agyMachineAccounts();

  /** The models agy lists on this login, which its plan decides; none when agy does not answer there. */
  const readAgyModels = async (accountId: string): Promise<ReadonlyArray<Readonly<{ id: string; name: string }>>> => {
    const home = (await agyUsage.listHomes()).find((listed) => listed.accountId === accountId);
    if (!home && accountId !== AGY_DEFAULT_ACCOUNT_ID) return [];
    const login = { accountId, homeDir: home?.homeDir ?? null, entry: home?.entry ?? null };
    await agyModels.read([login], { maxAgeMs: AGY_LOGIN_MODELS_MAX_AGE_MS });
    return agyModels.known(login)?.models ?? [];
  };

  const leaseAdapter: AuditAccountLeaseAdapter = {
    listCandidates: async (agentId) => {
      if (agentId === 'agy') {
        const accounts = await agyUsage.read().catch(() => []);
        const candidates: AuditAccountCandidate[] = accounts.map((acct) => ({
          accountId: acct.accountId,
          lowestRemainingPercent: bestAgyGroupRemainingPercent(acct.meters),
        }));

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
        const accounts = await agyUsage.read().catch(() => []);
        const chosen =
          (preferredAccountId ? accounts.find((a) => a.accountId === preferredAccountId) : null)
          ?? accounts[0]
          ?? null;
        const accountId = chosen?.accountId ?? preferredAccountId ?? AGY_DEFAULT_ACCOUNT_ID;
        const meters = chosen?.meters ?? [];
        const lowestRemainingPercent = bestAgyGroupRemainingPercent(meters);
        // What this login lists, so the router can pick a model of another vendor than the primary's instead of leaving
        // agy on its unchecked default.
        const availableModels = await readAgyModels(accountId);
        const env =
          accountId !== AGY_DEFAULT_ACCOUNT_ID
            ? { [PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR]: join(agyAccountsDir, accountId) }
            : undefined;

        return {
          accountId,
          lowestRemainingPercent,
          availableModels,
          remainingPercentForModel: (modelId) => remainingPercentForAgyModel(meters, modelId),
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
