import { stat } from 'node:fs/promises';
import { basename, dirname, relative, sep } from 'node:path';

import {
  SharedFolderSearchRequestSchema,
  type SharedFolderSearch,
  type SharedFolderSearchResponse,
} from '@piggercode/protocol';

import type { LimitedCommandResult } from '@/agent/runtime/process/runLimitedCommand';
import { escapeForGlob, runPackagedRipgrep } from '@/integrations/ripgrep/packagedRipgrep';

import { admitSharedFolderRequest, realpathOrNull } from './admitSharedFolderRequest';
import { pathsNamedBy } from './pathPatterns';
import { isWithin } from './sharedFolderMounts';
import { fromSharedFolderPath } from './sharedFolderPaths';

/** What an agent takes in one answer: of a longer one, Codex passes on some 10,000 tokens, its middle left out. */
const MAX_ANSWER_BYTES = 40_000;
const MORE_FOUND = '(More was found than fits here. Narrow the search with a path, a glob or a more exact pattern.)';
const SOME_UNREADABLE = '(Some files could not be read.)';

const refused = (error: string): SharedFolderSearchResponse => ({ success: false, error });

/**
 * ripgrep's own arguments for a search from `start`, a real path from the project. It runs nothing, reads no settings of
 * its own and follows no links. A file is looked for in its folder, as no pattern holds for a file that is itself an
 * argument. `--iglob` counts before `--glob`, in whatever order they come.
 */
function ripgrepArguments(search: SharedFolderSearch, start: string, isFile: boolean): string[] {
  const only = isFile ? [`/${start.split(sep).map(escapeForGlob).join('/')}`] : search.globs;
  return [
    '--no-config', '--no-messages', '--color=never', '--hidden', '--sort=path', '--null',
    ...(search.kind === 'files' ? ['--files'] : [
      '--heading', '--line-number', '--max-columns=400', '--max-columns-preview',
      ...(search.literal ? ['--fixed-strings'] : []),
      ...(search.ignoreCase ? ['--ignore-case'] : []),
      ...(search.context ? [`--context=${search.context}`] : []),
      ...(search.filesOnly ? ['--files-with-matches'] : []),
      `--regexp=${search.pattern}`,
    ]),
    ...(isFile ? ['--max-depth=1'] : []),
    ...only.map((glob) => `--glob=${glob}`),
    ...['**/.git', ...search.leaveOut].flatMap((path) => [`--iglob=!${path}`, `--iglob=!${path}/**`]),
    '--', (isFile ? dirname(start) : start) || '.',
  ];
}

const listsFilesOnly = (search: SharedFolderSearch): boolean => search.kind === 'files' || search.filesOnly === true;

/**
 * ripgrep's output, file by file. Each path ends with a NUL (`--null`), a file's lines all hold text and an empty one
 * ends them. What was cut off is left out: a path without its NUL, and the rest of a line.
 */
function readFoundFiles(search: SharedFolderSearch, output: string): Readonly<{ path: string; lines: string }>[] {
  const parts = output.split('\0');
  if (listsFilesOnly(search)) return parts.slice(0, -1).map((path) => ({ path, lines: '' }));
  let path = parts.shift() ?? '';
  return parts.map((part) => {
    const end = part.indexOf('\n\n');
    const file = { path, lines: part.slice(0, (end < 0 ? part.lastIndexOf('\n') : end) + 1) };
    path = end < 0 ? '' : part.slice(end + 2);
    return file;
  });
}

/** What the agent is told of what ripgrep found: nothing of a file it may not read, also where ripgrep did not know it. */
export function answerSearch(search: SharedFolderSearch, found: LimitedCommandResult): SharedFolderSearchResponse {
  if (found.end === 'notStarted') return refused('The search program did not start on the computer that shares this folder. Install PiggerCode there again.');
  if (found.end === 'cancelled') return refused('The search was cancelled: its caller stopped waiting.');
  if (found.end === 'finished' && found.exitCode < 0) {
    return refused('The search program was ended on the computer that shares this folder before it was done. Try again, or narrow the search.');
  }
  if (found.end === 'finished' && found.exitCode > 1 && found.stderr) {
    return refused(`The search could not be carried out: ${found.stderr.trim()}`);
  }
  const mayNotBeRead = pathsNamedBy(search.leaveOut);
  // From the project itself, ripgrep writes each path with a `./`.
  const text = readFoundFiles(search, found.stdout)
    .map(({ path, lines }) => ({ path: path.replace(/^\.\//u, ''), lines }))
    .filter(({ path }) => !mayNotBeRead(path))
    .map(({ path, lines }) => `${path}\n${lines}`)
    .join(listsFilesOnly(search) ? '' : '\n');
  const note = found.end === 'outputLimit' ? MORE_FOUND : found.exitCode > 1 ? SOME_UNREADABLE : null;
  return { success: true, text: [text || 'Nothing found.', ...(note ? [note] : [])].join('\n') };
}

/**
 * Searches `project`, a real path, and stays in it: where it starts is the real path of `search.in`, so a link leads
 * neither out of the project nor past what the agent may not read. Nothing of this computer's own paths goes back.
 */
export async function searchProject(project: string, search: SharedFolderSearch, signal?: AbortSignal): Promise<SharedFolderSearchResponse> {
  const named = fromSharedFolderPath(project, search.in);
  const place = named === null ? null : await realpathOrNull(named);
  if (named === null || (place !== null && !isWithin(place, project))) return refused('That path leads out of the project.');
  const kind = place === null ? null : await stat(place).catch(() => null);
  if (place === null || (!kind?.isFile() && !kind?.isDirectory())) {
    return refused('There is no such file or folder in the project.');
  }

  return answerSearch(search, await runPackagedRipgrep(
    ripgrepArguments(search, relative(project, place), kind.isFile()),
    { cwd: project, maxOutputBytes: MAX_ANSWER_BYTES, ...(signal ? { signal } : {}) },
  ));
}

/**
 * Searches a project in a folder this computer shares, for the server that asks (`sharedFolder.search`): an agent there
 * that may only look. Admitted like every request about a shared folder (`admitSharedFolderRequest`); it ends once
 * `signal` aborts, when the server stops waiting.
 */
export async function serveSharedFolderSearch(input: unknown, signal?: AbortSignal): Promise<SharedFolderSearchResponse> {
  const parsed = SharedFolderSearchRequestSchema.safeParse(input);
  if (!parsed.success) return refused('Invalid search request.');
  const admitted = await admitSharedFolderRequest(parsed.data);
  return admitted.refusal
    ? refused(admitted.refusal.error)
    : await searchProject(admitted.placeReal, parsed.data.search, signal);
}
