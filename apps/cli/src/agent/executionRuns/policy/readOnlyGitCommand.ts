/**
 * The git commands with which a read-only run can look at changes, and what each needs so that git starts neither an
 * external diff program nor a text converter.
 */
const LOOKING_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  status: [],
  diff: ['--no-ext-diff', '--no-textconv'],
  log: ['--no-ext-diff', '--no-textconv'],
  show: ['--no-ext-diff', '--no-textconv'],
  blame: ['--no-textconv'],
  'merge-base': [],
};
const EXACT_COMMANDS = new Set(['branch --show-current', 'rev-parse --show-toplevel']);

const ALLOWED_OPTION = /^(?:--|-[npsw]|-sb|-\d+|-U\d+|-L.*|--(?:stat|numstat|shortstat|name-only|name-status|oneline|cached|staged|short|branch|porcelain|no-color|max-count=\d+))$/;

/** One command of plain words: no quotes, variables, file patterns, braces, redirections or further commands. */
const PLAIN_WORDS = /^[\p{L}\p{N}_@%+=:,./^~ -]+$/u;

/**
 * Commands that only show something write all the same: git brings its index up to date, keeps the results of text
 * converters in the repository, starts its file watcher and, in a partial clone, fetches the contents that are missing.
 * With these switches it does none of it; an empty list of protocols leaves it no way to fetch, in every version.
 */
const WITHOUT_WRITING = [
  'GIT_ALLOW_PROTOCOL=',
  'git',
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'diff.autoRefreshIndex=false',
];

/** The same look in the form that leaves the repository as it is, or null for any other command. */
export function toReadOnlyGitCommand(command: string): string | null {
  if (!PLAIN_WORDS.test(command)) return null;
  const [program, name, ...rest] = command.trim().split(/ +/);
  if (program !== 'git' || name === undefined) return null;
  if (EXACT_COMMANDS.has([name, ...rest].join(' '))) return [...WITHOUT_WRITING, name, ...rest].join(' ');

  const needed = Object.hasOwn(LOOKING_COMMANDS, name) ? LOOKING_COMMANDS[name] : undefined;
  if (!needed || rest.some((word) => word.startsWith('-') && !ALLOWED_OPTION.test(word))) return null;
  // In quotes, since some shells make file names of `^` and `~` as well, and a file can be called like an option.
  return [...WITHOUT_WRITING, name, ...needed, ...rest.map((word) => `'${word}'`)].join(' ');
}
