import { isFolderTrustedInAgy } from '@/backends/agy/nativeTerminal/agyFolderTrust';
import { isFolderTrustedInClaude } from '@/backends/claude/utils/claudeFolderTrust';
import { isFolderTrustedInCodex } from '@/backends/codex/nativeTerminal/codexFolderTrust';

/**
 * Whether the user has told any of the agents on this computer that they trust this folder.
 *
 * In a terminal every agent asks before it runs what a folder brings along (hooks, key helpers, MCP servers) and
 * before it follows the folder's settings, which may send the login elsewhere. Started without a terminal, Claude and
 * agy ask nobody and do all that. So whoever starts them that way lets the folder's own settings in only when this
 * holds. The question is about what the folder holds, whoever asks it, so one yes is enough; which folders it covers
 * is each agent's own rule.
 */
export async function isFolderTrusted(directory: string): Promise<boolean> {
  const answers = await Promise.all(
    [isFolderTrustedInClaude, isFolderTrustedInCodex, isFolderTrustedInAgy].map((ask) => ask(directory)),
  );
  return answers.includes(true);
}
