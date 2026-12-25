import type { CommandContext } from '@/cli/commandRegistry';
import { runBackendSessionCliCommand } from '@/cli/runBackendSessionCliCommand';

/** `piggercode agy`: Antigravity. */
export async function handleAgyCliCommand(context: CommandContext): Promise<void> {
  await runBackendSessionCliCommand({
    context,
    agentId: 'agy',
    loadTerminal: async () => (await import('@/backends/agy/nativeTerminal/agyNativeTerminal')).agyNativeTerminal,
  });
}
