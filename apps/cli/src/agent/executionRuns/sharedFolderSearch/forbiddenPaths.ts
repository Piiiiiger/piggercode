import { dirname, relative } from 'node:path';

import { escapeForGlob } from '@/integrations/ripgrep/packagedRipgrep';

/**
 * Something the user forbids an agent to read: `pattern` counts from the folder `base` (an absolute path) and means what
 * it names, with all that is below it. It is written as in a .gitignore: `*` and `?` within a step, `**` for any depth,
 * `[a-c]`, `[!a]`, a `\` before what stands for itself; and `{a,b}` for either. Each agent's own rules, which are written
 * otherwise, are turned into this beside that agent (`forbiddenByClaudeRules`, `forbiddenByCodexProfile`,
 * `forbiddenByAgyRules`).
 */
export type ForbiddenPath = Readonly<{ base: string; pattern: string }>;

const GLOB_TOKEN = /\\(.)|(\*+)|(\?)|\[([!^]?)(\]?[^\]]*)\]|([^])/gsu;
const escapeForRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');

function isRegExp(source: string): boolean {
  try {
    return Boolean(new RegExp(source, 'u'));
  } catch {
    return false;
  }
}

/** One step of a pattern's path: as ripgrep takes it, and as this file compares it with the name of a folder. */
function readStep(step: string): Readonly<{ glob: string; names: (folder: string) => boolean }> {
  let glob = '';
  let source = '';
  for (const [, escaped, any, one, not, listed, plain] of step.matchAll(GLOB_TOKEN)) {
    const set = listed === undefined ? '' : `[${not ? '^' : ''}${listed.replace(/[\]^[]/gu, '\\$&')}]`;
    if (any || (set && (set.includes('\\\\') || !isRegExp(set)))) {
      // Also for a set that programs read differently, or not at all: rather more is left out than less.
      glob += '*';
      source += '.*';
    } else if (one) {
      glob += '?';
      source += '.';
    } else if (set) {
      glob += `[${not ? '!' : ''}${listed}]`;
      source += set;
    } else {
      const text = escaped ?? plain ?? '';
      glob += escapeForGlob(text);
      source += escapeForRegExp(text);
    }
  }
  const pattern = new RegExp(`^${source}$`, 'isu');
  return { glob, names: (folder) => pattern.test(folder) };
}

/** `{a,b}` written out. */
function writeOutChoices(pattern: string): string[] {
  const choice = /(?<!\\)\{((?:\\.|[^{}\\])*)\}/su.exec(pattern);
  if (!choice) return [pattern];
  const [before, after] = [pattern.slice(0, choice.index), pattern.slice(choice.index + choice[0].length)];
  return choice[1]!.split(/(?<!\\),/u).flatMap((text) => writeOutChoices(before + text + after));
}

/** The steps of a pattern from its base; a `..` it begins with moves the base up. */
function readSteps(base: string, pattern: string): Readonly<{ base: string; steps: readonly string[] }> {
  const steps: string[] = [];
  let from = base;
  for (const step of pattern.split('/')) {
    if (step === '' || step === '.') continue;
    if (step !== '..') steps.push(step);
    else if (steps.pop() === undefined) from = dirname(from);
  }
  return { base: from, steps };
}

/** What of a pattern is left in the last of `folders`, which lead down from its base; an empty rest means that whole folder. */
function restsBelow(steps: readonly string[], folders: readonly string[]): (readonly string[])[] {
  const [step, ...laterSteps] = steps;
  const [folder, ...deeperFolders] = folders;
  if (step === undefined || folder === undefined) return [steps];
  if (step === '**') return [...restsBelow(laterSteps, folders), ...restsBelow(steps, deeperFolders)];
  return readStep(step).names(folder) ? restsBelow(laterSteps, deeperFolders) : [];
}

const foldersOf = (path: string): string[] => path.split('/').filter(Boolean);
const leadsOut = (path: string): boolean => foldersOf(path)[0] === '..';

/**
 * What a search in the project `root` leaves out so that it shows nothing of `forbidden`, as the computer that searches
 * takes it (`SharedFolderSearch.leaveOut`): from the project, `/`-separated. Null when nothing of the project may be read.
 */
export function leaveOutOfSearch(forbidden: readonly ForbiddenPath[], root: string): string[] | null {
  const leftOut = new Set<string>();
  for (const { base, steps } of forbidden.flatMap((path) => writeOutChoices(path.pattern).map((written) => readSteps(path.base, written)))) {
    const down = relative(base, root);
    const up = relative(root, base);
    if (leadsOut(down) && leadsOut(up)) continue;
    const inRoot = leadsOut(down) ? [[...foldersOf(up).map(escapeForGlob), ...steps]] : restsBelow(steps, foldersOf(down));
    for (const rest of inRoot) {
      if (rest.every((step) => /^\*+$/u.test(step))) return null;
      leftOut.add(`/${rest.map((step) => (step === '**' ? step : readStep(step).glob)).join('/')}`);
    }
  }
  return [...leftOut];
}
