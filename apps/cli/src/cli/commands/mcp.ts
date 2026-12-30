
import type { CommandContext } from '@/cli/commandRegistry';
import { mapUnknownErrorToControlError } from '@/cli/control/controlErrorMapping';
import { wantsJson, printJsonEnvelope } from '@/cli/output/jsonEnvelope';

import { resolveMcpCommandDeps, type McpCommandDeps } from './mcp/deps';
import { runMcpServeCommand } from './mcp/serve';
import { fail } from '@piggercode/cli-common/output';

function isHelpToken(value: string): boolean {
  const trimmed = String(value ?? '').trim();
  return trimmed === 'help' || trimmed === '--help' || trimmed === '-h';
}

const MCP_USAGE = 'piggercode mcp serve [--session <session-id>]';

function resolveCommandKind(args: readonly string[]): string {
  const subcommand = args[0];
  return subcommand === 'serve' || subcommand === 'start' ? 'mcp_serve' : 'mcp_unknown';
}

export async function handleMcpCommand(args: string[], deps?: Partial<McpCommandDeps>): Promise<void> {
  const json = wantsJson(args);
  const subcommand = String(args[0] ?? '').trim();
  const kind = resolveCommandKind(args);

  try {
    if (!subcommand || isHelpToken(subcommand)) {
      console.log(MCP_USAGE);
      return;
    }
    if (kind !== 'mcp_serve') throw new Error(`Usage: ${MCP_USAGE}`);
    if (isHelpToken(String(args[1] ?? ''))) {
      console.log(MCP_USAGE);
      return;
    }
    await runMcpServeCommand(args, resolveMcpCommandDeps(deps));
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

export async function handleMcpCliCommand(context: CommandContext): Promise<void> {
  const args = context.args.slice(1);
  const json = wantsJson(args);
  const kind = resolveCommandKind(args);

  try {
    await handleMcpCommand(args);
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
