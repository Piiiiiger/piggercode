import { escapeForGlob } from '@/integrations/ripgrep/packagedRipgrep';

/**
 * One step of a pattern for paths, written as in a .gitignore: `*` and `?` within a step, `**` for any depth, `[a-c]`,
 * `[!a]`, a `\` before what stands for itself.
 */
export type PatternStep = Readonly<{
  written: string;
  /**
   * As ripgrep takes it, which compares bytes: there a `?` or a set stands for no `é` or `密`, and `Ä` is not `ä`, nor
   * itself stored as two characters. So it misses names that `names` knows.
   */
  glob: string;
  names: (name: string) => boolean;
}>;

const GLOB_TOKEN = /\\(.)|(\*+)|(\?)|\[([!^]?)(\]?[^\]]*)\]|([^])/gsu;
/** In a set, what gitignore and ripgrep do not take for the same: nothing (`[!]`), a `\` and the likes of `[:alpha:]`. */
const READ_DIFFERENTLY_IN_A_SET = /^$|\\|\[[:.=]/u;
const escapeForRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');

function isRegExp(source: string): boolean {
  try {
    return Boolean(new RegExp(source, 'u'));
  } catch {
    return false;
  }
}

/** What a step says, and the pieces around its `*` as regular expressions, each of which fits a fixed number of characters. */
function readGlob(written: string): Readonly<{ glob: string; pieces: readonly string[] }> {
  let glob = '';
  let piece = '';
  const pieces: string[] = [];
  for (const [, escaped, any, one, not, listed, plain] of written.matchAll(GLOB_TOKEN)) {
    if (listed !== undefined) {
      const set = `[${not ? '^' : ''}${listed.replace(/[\]^[]/gu, '\\$&')}]`;
      if (READ_DIFFERENTLY_IN_A_SET.test(listed) || ![set, set.normalize('NFC')].every(isRegExp)) {
        // Not even where it ends is certain then: rather more is left out than less.
        return { glob: `${glob}*`, pieces: [...pieces, piece, ''] };
      }
      glob += `[${not ? '!' : ''}${listed}]`;
      piece += set;
    } else if (any) {
      glob += '*';
      pieces.push(piece);
      piece = '';
    } else if (one) {
      glob += '?';
      piece += '.';
    } else {
      const text = escaped ?? plain ?? '';
      glob += escapeForGlob(text);
      piece += escapeForRegExp(text);
    }
  }
  return { glob, pieces: [...pieces, piece] };
}

/**
 * Whether the pieces follow each other in a name, from its start to its end. Each is taken where it comes first, which
 * leaves the most room for the others: so nothing is tried twice, as one regular expression would with several `*`.
 */
function fits(pieces: readonly string[]): (name: string) => boolean {
  const last = pieces.length - 1;
  const inOrder = pieces.map((piece, at) => new RegExp(`${at === 0 ? '^' : ''}${piece}${at === last ? '$' : ''}`, 'gisu'));
  return (name) => {
    let end = 0;
    return inOrder.every((piece) => {
      piece.lastIndex = end;
      const found = piece.test(name);
      end = piece.lastIndex;
      return found;
    });
  };
}

export function readPatternStep(written: string): PatternStep {
  const { glob, pieces } = readGlob(written);
  const fitsAsStored = fits(pieces);
  // A letter and its accent can be stored as one character or as two, and typed as either.
  const fitsComposed = fits(pieces.map((piece) => piece.normalize('NFC')));
  return {
    written,
    glob: written === '**' ? written : glob,
    names: (name) => fitsAsStored(name) || fitsComposed(name.normalize('NFC')),
  };
}

/** The names of the folders a `/`-separated path leads through, and its own. */
export const foldersOf = (path: string): string[] => path.split('/').filter(Boolean);

/**
 * The steps a pattern can be at in the last of `folders`, which lead down from its base: each once, in however many ways
 * it got there. After the last step it names that whole folder.
 */
function stepsReached(steps: readonly PatternStep[], folders: readonly string[]): ReadonlySet<number> {
  let reached = new Set([0]);
  for (const folder of folders) {
    const next = new Set<number>();
    for (const at of reached) {
      const step = steps[at];
      if (step === undefined) next.add(at);
      else if (step.written === '**') {
        next.add(at);
        // It can also stand for nothing here: the step after it is looked at in this same round.
        reached.add(at + 1);
      } else if (step.names(folder)) next.add(at + 1);
    }
    reached = next;
  }
  return reached;
}

/** What of a pattern is left in the last of `folders`, which lead down from its base; an empty rest means that whole folder. */
export function restsBelow(steps: readonly PatternStep[], folders: readonly string[]): (readonly PatternStep[])[] {
  return [...stepsReached(steps, folders)].map((at) => steps.slice(at));
}

/** Whether a path is what one of `patterns` names, or lies below it. All of them count from the same folder. */
export function pathsNamedBy(patterns: readonly string[]): (path: string) => boolean {
  const read = patterns.map((pattern) => foldersOf(pattern).map(readPatternStep));
  return (path) => {
    const folders = foldersOf(path);
    return read.some((steps) => stepsReached(steps, folders).has(steps.length));
  };
}
