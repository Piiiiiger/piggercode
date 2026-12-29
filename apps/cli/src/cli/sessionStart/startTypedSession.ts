import { randomUUID } from 'node:crypto';

import { AGENTS_CORE, type AgentId } from '@piggercode/agents';

import { resolveRequestedSessionDirectory } from '@/agent/runtime/resolveRequestedSessionDirectory';
import type { AgentCommandArgs } from '@/cli/agentCommandArgs';
import { attachToStartedSession } from '@/cli/commands/attach';
import { handleResumeCommand } from '@/cli/commands/resume';
import { tryHandleApprovalRequestCreated } from '@/cli/commands/session/shared/tryHandleApprovalRequestCreated';
import { parseConnectedServicesBindingsJson, parseConnectedServicesLaunchAuth } from '@/cli/connectedServicesLaunchAuth';
import type { Credentials } from '@/persistence';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { LEAVE_TERMINAL_KEYS } from '@/terminal/attachment/tmuxAttach';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';
import { promptSecret } from '@/terminal/prompts/promptSecret';
import { authAndSetupMachineIfNeeded } from '@/ui/auth';

import { startCliSession, type CliSessionStart } from './startCliSession';

/**
 * `piggercode codex`, `claude`, `agy` or plain `piggercode`, typed in a terminal: the service opens the agent's
 * terminal, as it does for the app, and this window joins it.
 */
export async function startTypedSession(params: Readonly<{
  agentId: AgentId;
  /** False for plain `piggercode`, which runs the default agent. */
  agentNamed: boolean;
  args: AgentCommandArgs;
}>): Promise<void> {
  const { agentId, agentNamed, args } = params;
  const command = agentNamed ? `piggercode ${agentId}` : 'piggercode';
  const mistyped = agentNamed ? undefined : args.unknown[0];
  if (mistyped && !mistyped.startsWith('-')) {
    throw new Error(`Unknown command "${mistyped}". See: piggercode --help`);
  }
  refuseWhatIsNotTakenHere({ agentId, command, args });
  const start = readStart(agentId, args);
  let signedIn: Promise<Credentials> | undefined;
  // Also sees to it that the service runs: it opens the session.
  const signIn = () => signedIn ??= authAndSetupMachineIfNeeded().then(({ credentials }) => credentials);

  if (!agentNamed && args.resume) {
    const credentials = await signIn();
    if (await fetchSessionById({ token: credentials.token, sessionId: args.resume })) {
      if (args.directory || hasOtherChoices(start)) {
        throw new Error('A PiggerCode session is reopened with the choices it was started with: give only --resume.');
      }
      await handleResumeCommand([args.resume]);
      return;
    }
  }

  const result = await startCliSession({
    start,
    signIn: async () => {
      const credentials = await signIn();
      // Said now: the terminal takes a few seconds to open, and then it covers what this window shows.
      console.log(`Opening ${AGENTS_CORE[agentId].cliSubcommand}. To leave it running: ${LEAVE_TERMINAL_KEYS}.`);
      return credentials;
    },
    attemptId: randomUUID(),
    promptSecretFn: isInteractiveTerminal() ? promptSecret : null,
  });
  if (result.kind === 'approval_requested') {
    await tryHandleApprovalRequestCreated({ envelopeKind: 'session_create', json: false, result: result.request });
    return;
  }
  if (result.kind === 'failed') {
    const reason = result.message ?? result.code;
    throw new Error(result.outcomeUnknown
      ? `${reason}\nThe session may still open: "piggercode session list --active" shows it.`
      : reason);
  }

  console.log(`Session ${result.sessionId} started. It goes on when you leave it:`);
  console.log(`  piggercode attach ${result.sessionId}        come back to it`);
  console.log(`  piggercode session stop ${result.sessionId}  end it`);
  await attachToStartedSession(result.sessionId);
}

function refuseWhatIsNotTakenHere(params: Readonly<{
  agentId: AgentId;
  command: string;
  args: AgentCommandArgs;
}>): void {
  const { agentId, command, args } = params;
  if (args.existingSessionId) {
    throw new Error(`${command} takes no --existing-session. To reopen a session: piggercode resume ${args.existingSessionId}`);
  }
  if (args.unknown.length > 0) {
    throw new Error(
      `${command} takes no ${args.unknown.join(' ')}. Set it inside ${AGENTS_CORE[agentId].cliSubcommand}, `
      + `or see what it takes: ${command} --help`,
    );
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      `${command} opens the session in this terminal, and this is none. `
      + `To start one from a script: piggercode session create --backend ${agentId} --prompt "..."`,
    );
  }
}

function readStart(agentId: AgentId, args: AgentCommandArgs): CliSessionStart {
  return {
    agentId,
    launchProfile: args.launchProfile,
    account: args.account ? parseConnectedServicesLaunchAuth(args.account) : null,
    input: {
      path: resolveRequestedSessionDirectory({ requestedDirectory: args.directory }),
      ...(args.modelId ? { modelId: args.modelId } : {}),
      ...(args.permissionMode ? { permissionMode: args.permissionMode } : {}),
      ...(args.agentModeId ? { agentModeId: args.agentModeId } : {}),
      ...(args.resume ? { resume: args.resume } : {}),
      ...(args.accountJson
        ? { connectedServices: parseConnectedServicesBindingsJson(args.accountJson, '--auth-json') }
        : {}),
    },
  };
}

/** Anything typed besides the folder and the conversation to reopen. */
function hasOtherChoices(start: CliSessionStart): boolean {
  const { path: _path, resume: _resume, ...choices } = start.input;
  return Object.keys(choices).length > 0 || start.launchProfile !== null || start.account !== null;
}
