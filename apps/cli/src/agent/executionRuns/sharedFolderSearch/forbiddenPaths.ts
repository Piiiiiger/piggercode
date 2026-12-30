import { dirname, relative } from 'node:path';

import { foldersOf, readPatternStep, restsBelow, type PatternStep } from '@/integrations/folderShare/pathPatterns';
import { escapeForGlob } from '@/integrations/ripgrep/packagedRipgrep';

/**
 * Something the user forbids an agent to read: `pattern` counts from the folder `base` (an absolute path) and means what
 * it names, with all that is below it. Its steps are written as in a .gitignore (`PatternStep`), and `{a,b}` is either.
 * Each agent's own rules, which are written otherwise, are turned into this beside that agent (`forbiddenByClaudeRules`,
 * `forbiddenByCodexProfile`, `forbiddenByAgyRules`).
 */
export type ForbiddenPath = Readonly<{ base: string; pattern: string }>;

/** `{a,b}` written out. */
function writeOutChoices(pattern: string): string[] {
  const choice = /(?<!\\)\{((?:\\.|[^{}\\])*)\}/su.exec(pattern);
  if (!choice) return [pattern];
  const [before, after] = [pattern.slice(0, choice.index), pattern.slice(choice.index + choice[0].length)];
  return choice[1]!.split(/(?<!\\),/u).flatMap((text) => writeOutChoices(before + text + after));
}

/** The steps of a pattern from its base; a `..` it begins with moves the base up. */
function readSteps(base: string, pattern: string): Readonly<{ base: string; steps: readonly PatternStep[] }> {
  const steps: string[] = [];
  let from = base;
  for (const step of pattern.split('/')) {
    if (step === '' || step === '.') continue;
    if (step !== '..') steps.push(step);
    else if (steps.pop() === undefined) from = dirname(from);
  }
  return { base: from, steps: steps.map(readPatternStep) };
}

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
    const inRoot = leadsOut(down)
      ? [[...foldersOf(up).map((name) => readPatternStep(escapeForGlob(name))), ...steps]]
      : restsBelow(steps, foldersOf(down));
    for (const rest of inRoot) {
      if (rest.every(({ written }) => /^\*+$/u.test(written))) return null;
      leftOut.add(`/${rest.map(({ glob }) => glob).join('/')}`);
    }
  }
  return [...leftOut];
}
