import { configuration } from '@/configuration';
import { createTmuxTerminalHostAdapter } from '@/integrations/tmux';
import { createZellijTerminalHostAdapter } from '@/integrations/zellij/adapter';
import { resolveZellijRuntimeBinary } from '@/integrations/zellij/runtimeBinary';
import { createHerdrTerminalHostAdapter } from '@/integrations/herdr/adapter';
import { resolveHerdrRuntimeBinary } from '@/integrations/herdr/runtimeBinary';

import { createTerminalHostRegistry, type TerminalHostRegistry } from './registry';

const DEFAULT_STARTUP_TIMEOUT_MS = 60_000;

export function resolveDefaultTerminalHostStartupTimeoutMs(): number {
  return Math.max(configuration.claudeUnifiedTerminalHostActionTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS);
}

export async function createDefaultTerminalHostRegistry(): Promise<TerminalHostRegistry> {
  const actionTimeoutMs = configuration.claudeUnifiedTerminalHostActionTimeoutMs;
  const zellijBinary = await resolveZellijRuntimeBinary().catch(() => null);
  const herdrBinary = await resolveHerdrRuntimeBinary({ actionTimeoutMs });
  return createTerminalHostRegistry([
    createTmuxTerminalHostAdapter(),
    ...(zellijBinary
      ? [createZellijTerminalHostAdapter({ zellijBinary, happyHomeDir: configuration.happyHomeDir, actionTimeoutMs })]
      : []),
    ...(herdrBinary
      ? [createHerdrTerminalHostAdapter({
        binary: herdrBinary,
        actionTimeoutMs,
        startupTimeoutMs: resolveDefaultTerminalHostStartupTimeoutMs(),
      })]
      : []),
  ]);
}
