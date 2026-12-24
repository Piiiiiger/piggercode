import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import type { ProjectMapAgentId } from '@piggercode/protocol';

import { classifyAuditExecutionError } from '@/agent/auditDiscussion/auditModelRouting';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import { ExecutionRunConnectedServicesUnavailableError } from '@/agent/executionRuns/runtime/prepareExecutionRunConnectedServices';
import { runEphemeralExecutionRunTextPromptWithRunnerConfig } from '@/agent/executionRuns/tasks/runEphemeralExecutionRunTextPromptWithRunnerConfig';
import { agyMachineAccounts } from '@/backends/agy/accounts/agyMachineAccounts';
import { PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR } from '@/backends/agy/executionRuns/agyExecutionRunIsolation';

import { ProjectMapGenerationError, untilStopped } from './projectMapGenerationError';

function projectMapPrompt(params: Readonly<{
  folder: string;
  language: string;
  files: Readonly<{ list: string; complete: boolean }>;
}>): string {
  const language = new Intl.DisplayNames(['en'], { type: 'language' }).of(params.language) ?? params.language;
  return `Look through the project in the folder ${params.folder} and write its map: an outline that lets someone who does not read code see what parts it is made of.

Only look. Do not change, create or delete any file. Answer with the whole map in one Markdown code block, and nothing after it.

Use only these forms:

# Project name

One or two sentences on what it does.

- Name \`relative path\`: one plain sentence on what this part is for
  - the next level, written the same way

Rules:
- Write it in ${language}. Keep names of files, commands and products as they are.
- Divide by what each part is responsible for; do not copy the folder structure. At most 3 levels.
- Usually 30 to 60 items. A small project gets as many as it needs, ten or so is fine: do not split one file into several items to reach a number.
- Paths must exist and are relative to the project folder. An item without a file or folder of its own gets no path.
- Leave out dependencies, build output and generated files.
- Write no keys, accounts, domains or IP addresses.
- If this is not a code project, divide it by subject or by stage of work.

Start with the README and the documentation, then read only what you need to name the parts correctly.

These are the project's folders with what is in them${params.files.complete ? '' : ' (not all of it: some folders or names are missing here)'}:

${params.files.list}`;
}

/** The path in the project a tool call is about, where it names one: each AI has its own words for that. */
function pathLookedAt(message: AgentMessage, folder: string): string | null {
  if (message.type !== 'tool-call') return null;
  const { args } = message;
  const absolute = Object.values(args).filter((value): value is string => typeof value === 'string' && isAbsolute(value));
  const reported = [args.locations, args.commandActions].flat()
    .map((entry) => (entry as Readonly<{ path?: unknown }> | null | undefined)?.path)
    .filter((path): path is string => typeof path === 'string');
  for (const named of [...absolute, ...reported]) {
    const path = relative(folder, resolve(folder, named));
    if (path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) return path;
  }
  return null;
}

/** Runs `use` with the environment of the login agy is to run on, chosen as for a session, and lets go of it afterwards. */
async function withAgyLogin<T>(signal: AbortSignal, use: (loginEnv: Readonly<Record<string, string>>) => Promise<T>): Promise<T> {
  const { broker } = agyMachineAccounts();
  const runnerKey = `project-map-${randomUUID()}`;
  const choosing = broker.chooseLaunchAccount({ runnerKey, modelId: null });
  try {
    const login = await untilStopped(signal, choosing);
    if (!login.ok) throw new ProjectMapGenerationError('no_account');
    return await use(login.accountHomeDir ? { [PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR]: login.accountHomeDir } : {});
  } finally {
    // Also after a choice that is still being made when the run is stopped.
    void choosing.catch(() => undefined).then(() => broker.handleSession({ kind: 'ended', runnerKey })).catch(() => undefined);
  }
}

export type AskForProjectMapParams = Readonly<{
  folder: string;
  agentId: ProjectMapAgentId;
  language: string;
  files: Readonly<{ list: string; complete: boolean }>;
  signal: AbortSignal;
  /** What the AI looks at now: a path inside the project. */
  onLookingAt: (path: string) => void;
}>;

/** Has the AI look through the project once, only reading, and gives its answer. */
export async function askForProjectMap(params: AskForProjectMapParams): Promise<string> {
  const run = async (loginEnv?: Readonly<Record<string, string>>): Promise<string> => (
    await runEphemeralExecutionRunTextPromptWithRunnerConfig({
      cwd: params.folder,
      sessionId: `project-map-${randomUUID()}`,
      runner: { backendTarget: { kind: 'builtInAgent', agentId: params.agentId }, permissionMode: 'read-only' },
      intent: 'project_map',
      prompt: projectMapPrompt(params),
      signal: params.signal,
      onMessage: (message) => {
        const path = pathLookedAt(message, params.folder);
        if (path) params.onLookingAt(path);
      },
      ...(loginEnv ? { loginEnv } : {}),
    })
  );
  try {
    return params.agentId === 'agy' ? await withAgyLogin(params.signal, run) : await run();
  } catch (error) {
    params.signal.throwIfAborted();
    if (error instanceof ProjectMapGenerationError) throw error;
    if (error instanceof ExecutionRunConnectedServicesUnavailableError) throw new ProjectMapGenerationError('no_account', { cause: error });
    throw new ProjectMapGenerationError(classifyAuditExecutionError(error).kind === 'usage_limit' ? 'usage_limit' : 'failed', { cause: error });
  }
}
