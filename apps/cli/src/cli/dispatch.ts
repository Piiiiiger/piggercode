import { logger } from '@/ui/logger';
import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { commandRegistry } from '@/cli/commandRegistry';
import { buildRootHelpText } from '@/cli/buildRootHelpText';
import { requireCatalogEntry } from '@/backends/catalog';
import { DEFAULT_CATALOG_AGENT_ID } from '@/backends/types';
import { applyDaemonAutostartEnvForInvocation } from '@/daemon/ensureDaemon';
import { applyEphemeralServerSelectionFromPrefixArgs } from '@/server/serverSelection';
import { resolveHelpCommandArgs, resolveHelpPageArgs } from './helpPage';
import packageJson from '../../package.json';
import { fail } from '@piggercode/cli-common/output';

export async function dispatchCli(params: Readonly<{
  args: string[];
  terminalRuntime: TerminalRuntimeFlags | null;
  rawArgv: string[];
}>): Promise<void> {
  const { terminalRuntime, rawArgv } = params;
  let args = params.args[0] === 'help' ? resolveHelpCommandArgs(params.args.slice(1)) : [...params.args];

  // Handle top-level version requests before backend resolution/auth flows.
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-v' || args[0] === 'version')) {
    console.log(packageJson.version);
    return;
  }
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(buildRootHelpText());
    return;
  }

  // If --version is passed - do not log, its likely daemon inquiring about our version
  if (!args.includes('--version')) {
    logger.debug('Starting happy CLI with args: ', rawArgv);
  }

  try {
    args = await applyEphemeralServerSelectionFromPrefixArgs(args);
  } catch (error) {
    console.error(fail(error instanceof Error ? error.message : String(error)));
    process.exit(1);
    return;
  }

  args = resolveHelpPageArgs(args) ?? args;

  // Check if first argument is a subcommand
  const subcommand = args[0];

  applyDaemonAutostartEnvForInvocation({ args, env: process.env });

  const commandHandler = (subcommand ? commandRegistry[subcommand] : undefined);
  if (commandHandler) {
    await commandHandler({ args, rawArgv, terminalRuntime });
    return;
  }

  const defaultEntry = requireCatalogEntry(DEFAULT_CATALOG_AGENT_ID);
  if (!defaultEntry.getCliCommandHandler) {
    throw new Error(`Default agent '${DEFAULT_CATALOG_AGENT_ID}' has no CLI command handler registered`);
  }
  const defaultHandler = await defaultEntry.getCliCommandHandler();
  await defaultHandler({ args, rawArgv, terminalRuntime });
}
