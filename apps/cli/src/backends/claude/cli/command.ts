import type { CommandContext } from '@/cli/commandRegistry';
import { runBackendSessionCliCommand } from '@/cli/runBackendSessionCliCommand';

/** `piggercode claude`, and plain `piggercode`. */
export async function handleClaudeCliCommand(context: CommandContext): Promise<void> {
  await runBackendSessionCliCommand({
    context,
    agentId: 'claude',
    loadTerminal: async () => (await import('@/backends/claude/nativeTerminal/claudeNativeTerminal')).claudeNativeTerminal,
  });
}
