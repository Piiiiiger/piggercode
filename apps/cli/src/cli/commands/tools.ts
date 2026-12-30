import chalk from 'chalk';

import type { CommandContext } from '@/cli/commandRegistry';
import { mapUnknownErrorToControlError } from '@/cli/control/controlErrorMapping';
import type { Credentials } from '@/persistence';
import { readCredentials } from '@/persistence';
import { wantsJson, printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { listBuiltInHappierTools } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { callBuiltInHappierTool } from '@/agent/tools/happierTools/callBuiltInHappierTool';
import { fail } from '@piggercode/cli-common/output';

type BuiltInToolEntry = Awaited<ReturnType<typeof listBuiltInHappierTools>>[number];

export type ToolsCommandDeps = Readonly<{
  readCredentials: () => Promise<Credentials | null>;
  listBuiltInHappierTools: () => Promise<ReadonlyArray<BuiltInToolEntry>> | ReadonlyArray<BuiltInToolEntry>;
  callBuiltInHappierTool: typeof callBuiltInHappierTool;
}>;

function resolveToolsCommandDeps(overrides?: Partial<ToolsCommandDeps>): ToolsCommandDeps {
  return {
    readCredentials,
    listBuiltInHappierTools: async () => listBuiltInHappierTools({ surface: 'cli' }),
    callBuiltInHappierTool,
    ...overrides,
  };
}

function getFlagValue(args: readonly string[], flag: string): string | null {
  const index = args.indexOf(flag);
  if (index === -1) return null;
  const value = args[index + 1];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function requireFlagValue(args: readonly string[], flag: string): string {
  const value = getFlagValue(args, flag);
  if (!value) throw new Error(`Missing required flag: ${flag}`);
  return value;
}

function resolveCommandKind(args: readonly string[]): string {
  const subcommand = String(args[0] ?? '').trim();
  if (subcommand === 'list') return 'tools_list';
  if (subcommand === 'call') return 'tools_call';
  return subcommand ? `tools_${subcommand}` : 'tools_unknown';
}

/** The one source of tools. Its name stays in the command and its answer: agents call `tools call --source piggercode`. */
const TOOL_SOURCE = 'piggercode';

const TOOLS_USAGE = `
${chalk.bold('piggercode tools')} - List and call the tools of a session

${chalk.bold('Usage:')}
  piggercode tools list [--json]
  piggercode tools call --source piggercode --tool <name> --args-json <json> --session-id <id> [--json]
`;

export async function handleToolsCommand(args: string[], overrides?: Partial<ToolsCommandDeps>): Promise<void> {
  const deps = resolveToolsCommandDeps(overrides);
  const json = wantsJson(args);
  const kind = resolveCommandKind(args);
  const subcommand = String(args[0] ?? '').trim();
  if (subcommand === 'help') {
    console.log(TOOLS_USAGE);
    return;
  }

  try {
    if (subcommand === 'list') {
      const tools = await deps.listBuiltInHappierTools();
      if (json) {
        await printJsonEnvelope({
          ok: true,
          kind,
          data: {
            sources: {
              [TOOL_SOURCE]: tools.map((tool) => ({
                name: tool.name,
                title: tool.title,
                description: tool.description,
                inputSchema: tool.inputSchema,
              })),
            },
          },
        });
        return;
      }

      console.log(TOOL_SOURCE);
      for (const tool of tools) console.log(`- ${tool.name}: ${tool.description}`);
      return;
    }

    if (subcommand === 'call') {
      const source = requireFlagValue(args, '--source');
      const toolName = requireFlagValue(args, '--tool');
      const argsJson = requireFlagValue(args, '--args-json');
      const parsedArgs = JSON.parse(argsJson);

      if (source !== TOOL_SOURCE) throw new Error(`Unknown tool source: ${source}. The only source is "${TOOL_SOURCE}".`);
      const credentials = await deps.readCredentials();
      if (!credentials) throw new Error('Not authenticated. Run "piggercode auth login" first.');
      const sessionAgentBridge = args.includes('--session-agent-bridge');
      const toolCallId = sessionAgentBridge ? (getFlagValue(args, '--tool-call-id') ?? '') : '';
      const result = await deps.callBuiltInHappierTool({
        credentials,
        sessionId: requireFlagValue(args, '--session-id'),
        toolName,
        args: parsedArgs,
        ...(sessionAgentBridge ? { invocation: 'session_agent_bridge' as const } : {}),
        ...(toolCallId ? { toolCallId } : {}),
      });

      if (json) {
        if (result.ok) {
          await printJsonEnvelope({
            ok: true,
            kind,
            data: {
              source,
              tool: toolName,
              isError: false,
              output: result.result,
            },
          }, { exitCode: 0 });
        } else {
          const candidates = 'candidates' in result && Array.isArray(result.candidates)
            ? result.candidates
            : undefined;
          await printJsonEnvelope({
            ok: false,
            kind,
            error: {
              code: result.errorCode,
              message: result.error,
              ...(candidates ? { candidates } : {}),
            },
          }, { exitCode: 1 });
        }
        return;
      }

      if (!result.ok) throw new Error(result.error);
      await writeJsonStdout(result.result, { pretty: true });
      return;
    }

    throw new Error('Usage: piggercode tools <list|call> ...');
  } catch (error) {
    if (!json) throw error;
    const mapped = mapUnknownErrorToControlError(error);
    await printJsonEnvelope(
      {
        ok: false,
        kind,
        error: { code: mapped.code, ...(mapped.message ? { message: mapped.message } : {}) },
      },
      { exitCode: mapped.unexpected ? 2 : 1 },
    );
  }
}

export async function handleToolsCliCommand(context: CommandContext): Promise<void> {
  const args = context.args.slice(1);
  const json = wantsJson(args);
  const kind = resolveCommandKind(args);

  try {
    await handleToolsCommand(args);
  } catch (error) {
    if (json) {
      const mapped = mapUnknownErrorToControlError(error);
      await printJsonEnvelope(
        {
          ok: false,
          kind,
          error: { code: mapped.code, ...(mapped.message ? { message: mapped.message } : {}) },
        },
        { exitCode: mapped.unexpected ? 2 : 1 },
      );
      return;
    }

    console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
    if (process.env.DEBUG) console.error(error);
    process.exitCode = typeof process.exitCode === 'number' && process.exitCode > 1 ? process.exitCode : 1;
  }
}
