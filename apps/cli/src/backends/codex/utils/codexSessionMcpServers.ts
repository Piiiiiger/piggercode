import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parse, stringify, type TomlTable } from 'smol-toml';

import { CODEX_STATUSLINE_MCP_SERVER_NAME } from '@/terminal/statusline/codexMcpServerName';
import { logger } from '@/ui/logger';
import { writeFileAtomicPreservingSymlink } from '@/utils/fs/writeFileAtomicPreservingSymlink';

export const CODEX_AUDIT_MCP_SERVER_NAME = 'piggercode';

/** The MCP servers a 「终端」 session gives Codex on its command line. */
export const CODEX_SESSION_MCP_SERVER_NAMES = [CODEX_AUDIT_MCP_SERVER_NAME, CODEX_STATUSLINE_MCP_SERVER_NAME] as const;

/** What config.toml says of such a server: switched off; the session's own `-c` switches it on and says how to run it. */
const PLACEHOLDER = { command: 'piggercode', enabled: false } as const;

/**
 * Adds the named servers to a Codex config.toml that PiggerCode generates, where it lacks them. Codex names a
 * conversation in a helper that reads config.toml without the `-c` of the command line, and fails on a server it knows
 * from there only ("invalid transport", codex 0.180.0): the conversation then never gets a name. A server the file
 * already has is the user's and stays as it is.
 */
export function withCodexSessionMcpServers(content: string, names: readonly string[]): string {
  const { config, servers, missing } = readMissingServers(content, names);
  if (missing.length === 0) return content;
  return appendServers(content, missing) ?? stringify({
    ...config,
    mcp_servers: { ...servers, ...Object.fromEntries(missing.map((name) => [name, { ...PLACEHOLDER }])) },
  });
}

/** The same for a config.toml that is the user's: it is only ever added to. */
export async function addCodexSessionMcpServers(codexHome: string, names: readonly string[]): Promise<void> {
  if (names.length === 0) return;
  const configPath = join(codexHome, 'config.toml');
  try {
    const content = await readFile(configPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const { missing } = readMissingServers(content, names);
    if (missing.length === 0) return;
    const next = appendServers(content, missing);
    if (next === null) throw new Error(`${configPath} takes no MCP server as a table of its own`);
    if (!writeFileAtomicPreservingSymlink(configPath, next, 0o600)) throw new Error(`Could not write ${configPath}`);
  } catch (error) {
    logger.infoFile('[codex-terminal] Could not add the session\'s MCP servers to the Codex config: Codex will not name its conversations', error);
  }
}

function readMissingServers(content: string, names: readonly string[]) {
  const config = parse(content);
  const value = config.mcp_servers;
  const servers: TomlTable = value && typeof value === 'object' && !Array.isArray(value) ? value as TomlTable : {};
  return { config, servers, missing: names.filter((name) => !(name in servers)) };
}

/** Null when the file cannot take them as tables of their own (its servers are written on one line). */
function appendServers(content: string, names: readonly string[]): string | null {
  const tables = names.map((name) => `[mcp_servers.${name}]\ncommand = ${JSON.stringify(PLACEHOLDER.command)}\nenabled = ${PLACEHOLDER.enabled}\n`);
  const next = [...(content.trim() ? [content.replace(/\n?$/, '\n')] : []), ...tables].join('\n');
  try {
    parse(next);
    return next;
  } catch {
    return null;
  }
}
