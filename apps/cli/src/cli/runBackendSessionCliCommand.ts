import chalk from 'chalk';

import type { AgentId } from '@piggercode/agents';
import { fail } from '@piggercode/cli-common/output';

import { parseAgentCommandArgs, type AgentCommandArgs } from '@/cli/agentCommandArgs';
import { buildRootHelpText } from '@/cli/buildRootHelpText';
import type { CommandContext } from '@/cli/commandRegistry';
import { passthroughProviderCliArgs } from '@/cli/providerCliPassthrough';
import { startTypedSession } from '@/cli/sessionStart/startTypedSession';
import { notifyDaemonSessionStartFailed } from '@/daemon/controlClient';
import { claimSessionRunnerOwnership, withSessionRunnerOwnership } from '@/daemon/sessionRunnerLock';
import { readCredentials } from '@/persistence';
import { LEAVE_TERMINAL_KEYS } from '@/terminal/attachment/tmuxAttach';
import { runNativeTerminal, type NativeTerminalProvider } from '@/terminal/nativeTerminal/runNativeTerminal';
import { authAndSetupMachineIfNeeded, ensureMachineIdForCredentials } from '@/ui/auth';
import { logger } from '@/ui/logger';

/**
 * `piggercode <agent>`: typed, it has the service open a session and joins it here; started by the service, it is the
 * process that runs the agent inside that session's terminal.
 */
export async function runBackendSessionCliCommand(params: Readonly<{
  context: CommandContext;
  agentId: AgentId;
  loadTerminal: () => Promise<NativeTerminalProvider>;
}>): Promise<void> {
  const { context, agentId, loadTerminal } = params;
  const agentNamed = context.args[0] === agentId;
  try {
    const args = parseAgentCommandArgs(agentNamed ? context.args.slice(1) : context.args);
    if (args.startedByService) {
      try {
        await runSessionTerminal({ args, loadTerminal, terminalRuntime: context.terminalRuntime });
      } catch (error) {
        await notifyDaemonSessionStartFailed(readErrorMessage(error));
        throw error;
      }
    } else if (args.helpRequested) {
      printHelp(agentId);
    } else if (args.versionRequested) {
      passthroughProviderCliArgs({ agentId, providerArgs: ['--version'] });
    } else {
      await startTypedSession({ agentId, agentNamed, args });
    }
  } catch (error) {
    logger.fatal(error);
    console.error(fail(readErrorMessage(error)));
    if (process.env.DEBUG) {
      console.error(error);
    }
    process.exit(1);
  }
}

/** Never blank: a host that refuses on each of its addresses fails with a code and no words. */
function readErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown error';
  return error.message.trim() || String((error as NodeJS.ErrnoException).code || error.name);
}

async function runSessionTerminal(params: Readonly<{
  args: AgentCommandArgs;
  loadTerminal: () => Promise<NativeTerminalProvider>;
  terminalRuntime: CommandContext['terminalRuntime'];
}>): Promise<void> {
  const { args } = params;
  if (args.unknown.length > 0) {
    logger.debug('[session] Passed over what this version does not take from the service', args.unknown);
  }
  await withSessionRunnerOwnership(async () => {
    if (args.existingSessionId) await claimSessionRunnerOwnership(args.existingSessionId);
    const terminal = params.loadTerminal();
    let credentials = await readCredentials();
    if (credentials) await ensureMachineIdForCredentials(credentials);
    else credentials = (await authAndSetupMachineIfNeeded()).credentials;
    await runNativeTerminal({
      provider: await terminal,
      credentials,
      ...(args.existingSessionId ? { existingSessionId: args.existingSessionId } : {}),
      ...(args.resume ? { resumeId: args.resume } : {}),
      controls: { permissionMode: args.permissionMode, agentModeId: args.agentModeId, modelId: args.modelId },
      terminalRuntime: params.terminalRuntime,
    });
  });
}

function printHelp(agentId: AgentId): void {
  console.log(`${buildRootHelpText()}
${chalk.bold(`Options of piggercode ${agentId}`)}
  --model <model-id>              Select the model
  --permission-mode <mode>        read-only, default, auto or yolo; --auto and --yolo are short for two of them
  --agent-mode plan               Start in plan mode (claude)
  --resume <conversation-id>      Reopen one of the agent's own conversations
  --launch-profile <id-or-name>   Start with a saved launch profile (claude, codex)
  --auth <default|cs:id>          Choose the PiggerCode account (claude, codex)
  -C, --cd <folder>               Start in this folder
  --version                       Print the agent's version

The session is the agent's own terminal, open in tmux. Set the agent's other options inside it. It goes on when you
leave it or close the window. To leave it: ${LEAVE_TERMINAL_KEYS}.

To start one from a script, with a title and a first message:
  piggercode session create --backend ${agentId} --title "My session" --prompt "Hello"
`);
}
