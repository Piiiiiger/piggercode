import { dirname, isAbsolute, resolve } from 'node:path';

import { providerCliOverrideEnvKey, readProviderCliOverride } from '@piggercode/cli-common/providers';
import { compareVersions } from '@piggercode/cli-common/update';

import { getDefaultClaudeCodePath } from '@/backends/claude/sdk/utils';
import { probeClaudeCli } from '@/backends/claude/sessionControls/probeClaudeInstalledRuntimeCapabilities';
import { resolveProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { logger } from '@/ui/logger';
import { FailureReasonError } from '@/utils/errors/failureReasonError';

/**
 * The first Claude Code that sends the key of a third-party account to its address and nowhere else, whatever the
 * settings of a trusted project name, once a host manages the service (`materializeClaudeKeyAuth`). By its change log,
 * those before 2.1.299 also sent such a key to Anthropic with requests of their own, and those before 2.1.300 took
 * proxies and certificates from a project's settings. docs/claude-feature-matrix.md says what was tried.
 */
const LEAST_VERSION = '2.1.300';

/**
 * How long Claude Code may take to say its version, which is long only the first time after an update. A terminal that
 * changes its account waits 45 s for all of the preparation, of which this is one part (`sendDaemonTerminalAccountSession`).
 */
const LONGEST_WAIT_MS = 15_000;

/** The program a terminal starts, or else the one a run without a terminal does, which looks in more places. */
function findClaude(processEnv: NodeJS.ProcessEnv): string | null {
  const own = readProviderCliOverride('claude', processEnv);
  if (own === null || isAbsolute(own)) {
    try {
      // The folders of a `PATH` can be relative ones.
      return resolve(resolveProviderCliLaunchSpec('claude', { processEnv })?.resolvedPath ?? getDefaultClaudeCodePath(processEnv));
    } catch (error) {
      logger.debug('[claude] Found no Claude Code for a third-party account', error);
    }
  }
  if (own === null) return null;
  throw new FailureReasonError(
    `With a third-party account, PIGGERCODE_CLAUDE_PATH must be the absolute path of Claude Code. It is ${JSON.stringify(own)} on the session's machine.`,
    { code: 'third_party_claude_path_invalid' },
  );
}

/**
 * The absolute path of the Claude Code this computer starts, if it keeps the key of a third-party account to itself; an
 * error with a reason if not. Whoever gets the key starts this path, not what they would find themselves.
 */
export async function requireClaudeForThirdPartyAccount(processEnv: NodeJS.ProcessEnv): Promise<string> {
  const program = findClaude(processEnv);
  const said = program === null ? null : await probeClaudeCli({
    args: ['--version'],
    cwd: dirname(program),
    timeoutMs: LONGEST_WAIT_MS,
    processEnv: { ...processEnv, [providerCliOverrideEnvKey('claude')]: program },
  });
  const version = /^(\d+\.\d+\.\d+(?:-[\w.-]+)?) \(Claude Code\)\s*$/mu.exec(said ?? '')?.[1];
  if (program !== null && version !== undefined && compareVersions(version, LEAST_VERSION) >= 0) return program;
  const found = program === null ? 'None was found' : `${program} ${version ? `is ${version}` : 'does not say its version'}`;
  throw new FailureReasonError(
    `Third-party accounts need Claude Code ${LEAST_VERSION} or later on the session's machine. ${found}.`,
    { code: 'third_party_claude_outdated', params: { version: LEAST_VERSION } },
  );
}
