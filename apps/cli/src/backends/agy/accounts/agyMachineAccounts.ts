import { homedir } from 'node:os';
import { join } from 'node:path';

import { AGY_DEFAULT_ACCOUNT_ID } from '@piggercode/protocol';

import { configuration } from '@/configuration';
import { usageLimitContinuation } from '@/daemon/connectedServices/continuation/continuationResumePrompt';
import { resolveConnectedServiceQuotaFreshnessMs } from '@/daemon/connectedServices/quotas/quotaFreshness';
import { DEFAULT_CONNECTED_SERVICE_QUOTA_FETCH_TIMEOUT_MS } from '@/daemon/connectedServices/quotas/quotaFetchTimeout';
import { resolveProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { createAgyAccountBroker, type AgyAccountBroker } from './agyAccountBroker';
import { createAgyNamespaceSupportCheck, isAgyLoginComplete, type AgyNamespaceSupport } from './agyAccountNamespace';
import { createAgyAccountUsageOwner, type AgyAccountUsageOwner } from './agyAccountUsageOwner';
import { isAgyHomeAdopted, resolveAgyAccountsDir } from './agyHomeAdoption';
import { createAgyLoginModels, type AgyLoginModels } from './agyLoginModels';

/** This machine's agy logins, as this process knows them. */
export type AgyMachineAccounts = Readonly<{
  accountsDir: string;
  isAgyInstalled: () => boolean;
  /** One check per process, shared by the choice of logins and the real home joining them. */
  namespaceSupport: () => Promise<AgyNamespaceSupport>;
  /** Their limits, in a file every process of this machine reads. */
  usage: AgyAccountUsageOwner;
  /** The models each of them offers. */
  models: AgyLoginModels;
  /** In the daemon: the only decider of which login an agy session runs on, at launch and while it runs. */
  broker: AgyAccountBroker;
}>;

function createAgyMachineAccounts(): AgyMachineAccounts {
  const accountsDir = resolveAgyAccountsDir();
  const realHomeDir = homedir();
  const isAgyInstalled = () => resolveProviderCliLaunchSpec('agy', { processEnv: process.env }) !== null;
  const namespaceSupport = createAgyNamespaceSupportCheck();
  // What starts agy is loaded on first use.
  const usage = createAgyAccountUsageOwner({
    storePath: join(configuration.activeServerDir, 'agy-account-usage.json'),
    defaultHomeDir: realHomeDir,
    accountsDir,
    isAgyInstalled,
    isHomeAdopted: () => isAgyHomeAdopted(accountsDir),
    probe: async (home) => (await import('./probeAgyAccountUsage')).probeAgyAccountUsage({
      homeDir: home.homeDir,
      separateHome: home.accountId !== AGY_DEFAULT_ACCOUNT_ID,
      timeoutMs: DEFAULT_CONNECTED_SERVICE_QUOTA_FETCH_TIMEOUT_MS,
    }),
  });
  const models = createAgyLoginModels({
    readModels: async (login) => (await import('./readAgyLoginModels')).readAgyLoginModels({
      login,
      realHomeDir,
      accountsDir,
      timeoutMs: DEFAULT_CONNECTED_SERVICE_QUOTA_FETCH_TIMEOUT_MS,
    }),
  });
  return {
    accountsDir,
    isAgyInstalled,
    namespaceSupport,
    usage,
    models,
    broker: createAgyAccountBroker({
      readUsage: usage.read,
      recordUsage: usage.record,
      refreshUsage: usage.refresh,
      models,
      listHomes: usage.listHomes,
      isLoginComplete: isAgyLoginComplete,
      namespaceSupport,
      isLoginGone: usage.isGone,
      continuation: () => usageLimitContinuation(getActiveAccountSettingsSnapshot()?.settings),
      quotaFreshnessMs: resolveConnectedServiceQuotaFreshnessMs(),
    }),
  };
}

let machineAccounts: AgyMachineAccounts | null = null;

/** The one set of these per process, so whatever learns something of a login tells the rest. */
export function agyMachineAccounts(): AgyMachineAccounts {
  return (machineAccounts ??= createAgyMachineAccounts());
}
