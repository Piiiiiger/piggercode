import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ConnectedServiceBindingsV1Schema,
  type TerminalAccountLaunchRequestV1,
  type TerminalAccountLaunchResponseV1,
} from '@piggercode/protocol';

import type { ExecutionRunConnectedServiceMaterializeResponseWire } from './contract';

export const FAKE_DAEMON_RUN_ACCOUNT_PROFILE_ID = 'test-account';

const PRIMARY_SERVICE_ID = { codex: 'openai-codex', claude: 'claude-subscription' } as const;
const HOME_ENV_KEY: Readonly<Record<string, string>> = { codex: 'CODEX_HOME', claude: 'CLAUDE_CONFIG_DIR' };

/**
 * Stands in for the PiggerCode daemon, a separate process, in tests of execution runs that are not about accounts.
 * A Codex or Claude run that names no account asks the daemon for one (`POST /terminal-account/launch`) and has the
 * daemon materialize it; this answers both as the daemon of a machine with one usable subscription account does,
 * with an empty home directory per run that release removes. Spread it over the daemon control client:
 *
 *   vi.mock('@/daemon/controlClient', async (importOriginal) => ({
 *     ...(await importOriginal<typeof import('@/daemon/controlClient')>()),
 *     ...(await import('@/daemon/connectedServices/runsBridge/fakeDaemonRunAccounts.testkit')).fakeDaemonRunAccounts(),
 *   }));
 */
export function fakeDaemonRunAccounts() {
  const homesByKey = new Map<string, string>();
  return {
    requestDaemonTerminalAccountLaunch: async (
      request: TerminalAccountLaunchRequestV1,
    ): Promise<TerminalAccountLaunchResponseV1> => ({
      ok: true,
      bindings: {
        v: 1,
        bindingsByServiceId: {
          [PRIMARY_SERVICE_ID[request.agentId]]: {
            source: 'connected',
            selection: 'profile',
            profileId: FAKE_DAEMON_RUN_ACCOUNT_PROFILE_ID,
          },
        },
      },
    }),
    materializeDaemonConnectedServicesForExecutionRun: async (body: Readonly<{
      agentId: string;
      materializationKey: string;
      connectedServicesBindingsRaw: unknown;
      sessionDirectory?: string | null;
    }>): Promise<ExecutionRunConnectedServiceMaterializeResponseWire> => {
      const bindings = ConnectedServiceBindingsV1Schema.parse(body.connectedServicesBindingsRaw);
      const home = mkdtempSync(join(tmpdir(), 'fake-daemon-run-account-'));
      homesByKey.set(body.materializationKey, home);
      const identity = {
        v: 1 as const,
        agentId: body.agentId,
        materializationKey: body.materializationKey,
        connectedServicesBindings: bindings,
      };
      return {
        env: { [HOME_ENV_KEY[body.agentId] ?? 'PIGGERCODE_TEST_ACCOUNT_HOME']: home },
        proof: identity,
        registration: {
          ...identity,
          brokerSelectionIdentity: null,
          runtimeAccountIdentitySelections: [],
          sessionDirectory: body.sessionDirectory ?? null,
          materializedRoot: home,
        },
      };
    },
    releaseDaemonConnectedServicesForExecutionRun: async (body: Readonly<{ materializationKey: string }>) => {
      const home = homesByKey.get(body.materializationKey);
      homesByKey.delete(body.materializationKey);
      if (home) rmSync(home, { recursive: true, force: true });
      return true;
    },
  };
}
