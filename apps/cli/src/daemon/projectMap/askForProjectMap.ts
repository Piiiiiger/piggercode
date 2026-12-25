import { isAbsolute, relative, resolve, sep } from 'node:path';

import type { ProjectMapAgentId } from '@piggercode/protocol';

import type { AgentMessage } from '@/agent/core/AgentMessage';

import { askOnce } from './askOnce';

function projectMapPrompt(params: Readonly<{
  folder: string;
  language: string;
  files: Readonly<{ list: string; complete: boolean }>;
}>): string {
  const language = new Intl.DisplayNames(['en'], { type: 'language' }).of(params.language) ?? params.language;
  return `Look through the project in the folder ${params.folder} and write its map: an outline that lets someone who does not read code see what parts it is made of.

Only look. Do not change, create or delete any file. Answer with the whole map in one Markdown code block, and nothing after it.

Use only these forms:

# Project name

One or two sentences on what it does.

- Name \`relative path\`: one plain sentence on what this part is for
  - the next level, written the same way

Rules:
- Write it in ${language}. Keep names of files, commands and products as they are.
- Divide by what each part is responsible for; do not copy the folder structure. At most 3 levels.
- Usually 30 to 60 items. A small project gets as many as it needs, ten or so is fine: do not split one file into several items to reach a number.
- Paths must exist and are relative to the project folder. An item without a file or folder of its own gets no path.
- Leave out dependencies, build output and generated files.
- Write no keys, accounts, domains or IP addresses.
- If this is not a code project, divide it by subject or by stage of work.

Start with the README and the documentation, then read only what you need to name the parts correctly.

These are the project's folders with what is in them${params.files.complete ? '' : ' (not all of it: some folders or names are missing here)'}:

${params.files.list}`;
}

/** The path in the project a tool call is about, where it names one: each AI has its own words for that. */
function pathLookedAt(message: AgentMessage, folder: string): string | null {
  if (message.type !== 'tool-call') return null;
  const { args } = message;
  const absolute = Object.values(args).filter((value): value is string => typeof value === 'string' && isAbsolute(value));
  const reported = [args.locations, args.commandActions].flat()
    .map((entry) => (entry as Readonly<{ path?: unknown }> | null | undefined)?.path)
    .filter((path): path is string => typeof path === 'string');
  for (const named of [...absolute, ...reported]) {
    const path = relative(folder, resolve(folder, named));
    if (path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) return path;
  }
  return null;
}

export type AskForProjectMapParams = Readonly<{
  folder: string;
  agentId: ProjectMapAgentId;
  language: string;
  files: Readonly<{ list: string; complete: boolean }>;
  signal: AbortSignal;
  /** What the AI looks at now: a path inside the project. */
  onLookingAt: (path: string) => void;
}>;

/** Has the AI look through the project once, only reading, and gives its answer. */
export async function askForProjectMap(params: AskForProjectMapParams): Promise<string> {
  return await askOnce({
    cwd: params.folder,
    agentId: params.agentId,
    permissionMode: 'read-only',
    prompt: projectMapPrompt(params),
    // It reads on without a pause and is not asked again: what it has read need not be kept for an hour, which costs more.
    start: { promptCache: '5m' },
    signal: params.signal,
    onMessage: (message) => {
      const path = pathLookedAt(message, params.folder);
      if (path) params.onLookingAt(path);
    },
  });
}
