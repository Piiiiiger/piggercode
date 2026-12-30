import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { SharedFolderSearch } from '@piggercode/protocol';
import { z } from 'zod';

import { SEARCH_SERVER_NAME, SEARCH_TOOL_NAMES } from './searchToolNames';

/** What an agent asks for; `in` is a path as the agent writes it, or missing for its own folder. */
export type AskedSearch =
  | Omit<Extract<SharedFolderSearch, { kind: 'text' }>, 'in' | 'leaveOut'> & Readonly<{ in?: string }>
  | Omit<Extract<SharedFolderSearch, { kind: 'files' }>, 'in' | 'leaveOut'> & Readonly<{ in?: string }>;

const ANNOTATIONS = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

const place = {
  path: z.string().min(1).optional().describe('The folder or file to look in: absolute, or relative to your working directory, which is also the default.'),
  globs: z.array(z.string().min(1)).optional().describe('Which files, as in a .gitignore, counted from the project: ["*.ts", "!**/*.test.ts"].'),
};

/** The server for one request of the agent. `search` says what was found, or why nothing could be. */
export function createSearchMcpServer(
  guide: string,
  search: (asked: AskedSearch) => Promise<Readonly<{ text: string; failed: boolean }>>,
): McpServer {
  const mcp = new McpServer({ name: SEARCH_SERVER_NAME, version: '1.0.0' }, { capabilities: { tools: {} }, instructions: guide });
  const answer = async (asked: AskedSearch) => {
    const { text, failed } = await search(asked);
    return { content: [{ type: 'text' as const, text }], ...(failed ? { isError: true } : {}) };
  };
  const [searchText, findFiles] = SEARCH_TOOL_NAMES;

  mcp.registerTool(searchText, {
    description: 'Search what is in the project’s files, with ripgrep on the computer that has them.',
    inputSchema: {
      pattern: z.string().min(1).describe('A regular expression as ripgrep takes it, for one line.'),
      literal: z.boolean().optional().describe('Take the pattern as plain text.'),
      ignoreCase: z.boolean().optional(),
      context: z.number().int().min(0).optional().describe('Lines to show around each match.'),
      filesOnly: z.boolean().optional().describe('Only the names of the files with a match.'),
      ...place,
    },
    annotations: ANNOTATIONS,
  }, async ({ path, globs = [], ...asked }) => await answer({ kind: 'text', ...asked, globs, ...(path ? { in: path } : {}) }));

  mcp.registerTool(findFiles, {
    description: 'List the project’s files by name.',
    inputSchema: place,
    annotations: ANNOTATIONS,
  }, async ({ path, globs = [] }) => await answer({ kind: 'files', globs, ...(path ? { in: path } : {}) }));

  return mcp;
}
