import { ProviderSessionInfoV1Schema, type ConnectedServiceBindingsV1 } from '@piggercode/protocol';

import { resolveClaudeProbeBinding } from '@/backends/claude/models/resolveClaudeModelProbeTarget';
import { findClaudeTranscript } from '@/backends/claude/utils/findClaudeTranscript';
import { resolveConfiguredClaudeConfigDir } from '@/backends/claude/utils/resolveConfiguredClaudeConfigDir';

import { resolveClaudeConnectedServiceStableConfigDir } from './resolveClaudeConnectedServiceStableAuthDir';

/**
 * Whether the conversation a session opens again has begun. Claude gives it an id at once, but keeps it in a file only
 * from its first message on: there is nothing to find of one that never got a message, as after a `/clear`. One that
 * had begun and whose file is gone must not come back as an empty one.
 */
export async function hasClaudeConversationBegun(params: Readonly<{
  conversationId: string;
  /** The folder the session works in. */
  workingDirectory: string;
  /** What the session's record at the relay says. */
  metadata: Readonly<Record<string, unknown>> | null;
  connectedServices: ConnectedServiceBindingsV1;
  activeServerDir: string;
  processEnv: NodeJS.ProcessEnv;
}>): Promise<boolean> {
  if (isTitled(params.conversationId, params.metadata)) return true;

  const account = resolveClaudeProbeBinding(params.connectedServices);
  const configDirs = [
    resolveConfiguredClaudeConfigDir({ env: params.processEnv }),
    account && resolveClaudeConnectedServiceStableConfigDir({ ...account, activeServerDir: params.activeServerDir, fallbackProfileId: '' }),
  ];
  for (const claudeConfigDir of configDirs) {
    if (!claudeConfigDir) continue;
    const kept = await findClaudeTranscript({
      claudeConfigDir, claudeSessionId: params.conversationId, workingDirectory: params.workingDirectory,
    });
    if (kept.kind === 'found') return true;
  }
  return false;
}

/** The title stays when the session goes over to another conversation; an older session's does not say whose it is. */
function isTitled(conversationId: string, metadata: Readonly<Record<string, unknown>> | null): boolean {
  const titled = ProviderSessionInfoV1Schema.safeParse(metadata?.providerSessionInfoV1);
  return titled.success ? titled.data.sessionId === conversationId : metadata?.summary !== undefined;
}
