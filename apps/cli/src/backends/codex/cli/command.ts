import type { CommandContext } from '@/cli/commandRegistry';
import { runBackendSessionCliCommand } from '@/cli/runBackendSessionCliCommand';

/** `piggercode codex`. */
export async function handleCodexCliCommand(context: CommandContext): Promise<void> {
  await runBackendSessionCliCommand({
    context,
    agentId: 'codex',
    loadTerminal: async () => (await import('@/backends/codex/nativeTerminal/codexNativeTerminal')).codexNativeTerminal,
  });
}
