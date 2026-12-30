import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { filesLeftOutOfSearch } from '@/agent/executionRuns/sharedFolderSearch/searchedFiles.testkit';

import { claudeReadingLimits } from './claudeReadingLimits';

const FILES = [
  '.env', '.env.example', 'a/.env', 'a/[id].txt', 'a/b/c.txt', 'a/b/top.key', 'a/build/out.txt', 'a/notes.txt', 'a/secrets/x.txt',
  'a/top.key', 'build/out.txt', 'docs/deep/y.md', 'docs/x.md', 'notes.txt', 'secrets/x.txt', 'top.key',
];

type Refused = Readonly<{
  /** `permissions.deny` of the user's own settings and of the project's. */
  user?: readonly string[];
  project?: readonly string[];
  /** Files there besides `FILES`. */
  also?: readonly string[];
  /** The files Claude Code's Read tool refused, each asked for by its whole path; or all of them. */
  refused: readonly string[] | 'all';
  /** Where the run was started, if not in the project itself: the project's own settings are not read then. */
  startedIn?: string;
  /** Left out although Claude Code reads them: a set that programs read differently. */
  leftOutToo?: readonly string[];
}>;

/** Recorded with Claude Code 2.1.358. */
const RECORDED: readonly Refused[] = [
  { user: ['Read(~/code/proj/notes.txt)'], project: ['Read(./.env*)'], refused: ['.env', '.env.example', 'a/.env', 'notes.txt'] },
  { project: ['Read(.env)', 'Read(*.key)', 'Read(secrets/**)'], refused: ['.env', 'a/.env', 'a/b/top.key', 'a/secrets/x.txt', 'a/top.key', 'secrets/x.txt', 'top.key'] },
  { user: ['Read(/notes.txt)', 'Read(docs)'], project: ['Read(/build/**)', 'Read(a/b)'], refused: ['a/b/c.txt', 'a/b/top.key', 'build/out.txt', 'docs/deep/y.md', 'docs/x.md'] },
  { user: ['Read(~/**/top.key)', 'Read(**/secrets/**)'], project: ['Read(/<project>/docs/**)'], refused: ['a/b/top.key', 'a/secrets/x.txt', 'a/top.key', 'docs/deep/y.md', 'docs/x.md', 'secrets/x.txt', 'top.key'] },
  { startedIn: 'a', user: ['Read(~/code/proj/a/notes.txt)'], project: ['Read(.env)', 'Read(top.key)'], refused: ['a/notes.txt'] },
  { user: ['Read(~/code/proj/*/notes.txt)', 'Read(~/code/**/x.txt)', 'Read(b)'], project: ['Read(*.{key,md})', 'Read(a/[i]*)'], refused: ['a/b/c.txt', 'a/b/top.key', 'a/notes.txt', 'a/secrets/x.txt', 'secrets/x.txt'] },
  { user: ['Read(/<home>/**/proj/docs)', 'Read(~/code/*/secrets/)'], project: ['Read(b/**)', 'Read(!notes.txt)', 'Read(a/*.txt)'], refused: ['a/[id].txt', 'a/b/c.txt', 'a/b/top.key', 'a/notes.txt', 'docs/deep/y.md', 'docs/x.md', 'secrets/x.txt'] },
  { user: ['Read(~/notes.txt)', 'Read(//top.key)'], refused: [] },
  { user: ['Read(NOTES.TXT)'], project: ['Read(/Docs/**)'], refused: ['a/notes.txt', 'docs/deep/y.md', 'docs/x.md', 'notes.txt'] },
  { project: ['Read(a/**/top.key)', 'Read(./docs/deep/)', 'Read(**/b/c*)'], refused: ['a/b/c.txt', 'a/b/top.key', 'a/top.key', 'docs/deep/y.md'] },
  { user: ['Read(~/code/proj)'], refused: 'all' },
  { user: ['Read(~/code/**)'], refused: 'all' },
  { user: ['Read(**)'], refused: 'all' },
  { user: ['Read'], refused: 'all' },
  { project: ['Read(a/\\\\[id\\\\].txt)', 'Read(sec?ets)', 'Read(doc[a-t])'], refused: ['a/[id].txt', 'a/secrets/x.txt', 'docs/deep/y.md', 'docs/x.md', 'secrets/x.txt'] },
  { also: ['a/x.key', 'a/x.pem', 'a/x.{key,pem}'], project: ['Read(a/*.{key,pem})'], refused: ['a/x.{key,pem}'] },
  { also: ['a/w*z.txt', 'a/wIz.txt'], user: ['Read(a/w\\\\*z.txt)'], refused: ['a/w*z.txt'] },
  { also: ['a/i.txt', 'a/p(1).txt'], user: ['Read(a/\\[id\\].txt)', 'Read(a/p\\(1\\).txt)'], refused: ['a/[id].txt', 'a/p(1).txt'] },
  { also: ['a/d.txt', 'a/n.txt', 'a/p(1).txt'], user: ['Read(a/[!n].txt)'], project: ['Read(a/p(1).txt)'], refused: ['a/n.txt', 'a/p(1).txt'] },
  { also: ['a/!.txt', 'a/^.txt', 'a/n.txt'], user: ['Read(a/[!n].txt)'], refused: ['a/!.txt', 'a/n.txt'] },
  { also: ['a/!.txt', 'a/^.txt', 'a/n.txt'], user: ['Read(a/[^n].txt)'], refused: ['a/^.txt', 'a/n.txt'] },
  { also: ['a/i.txt', 'a/n.txt', 'a/].txt'], user: ['Read(a/[h-j].txt)'], project: ['Read(a/[]n].txt)'], refused: ['a/i.txt'], leftOutToo: ['a/n.txt', 'a/].txt'] },
];

/** What Claude Code answers when it is asked for its settings, down to what is read of it. */
const settingsAnswer = (sources: Readonly<Record<string, Record<string, unknown>>>) => ({
  effective: {},
  sources: Object.entries(sources).map(([source, permissions]) => ({ source, settings: { model: 'sonnet', permissions } })),
  applied: { model: 'claude-sonnet-5-6' },
});

describe('what Claude Code’s settings keep out of a search', () => {
  it('is what Claude Code itself refuses to read', async () => {
    for (const { user = [], project: ofProject = [], also = [], refused, startedIn, leftOutToo = [] } of RECORDED) {
      const files = [...FILES, ...also];
      const leftOut = await filesLeftOutOfSearch(files, ({ home, project }) => {
        const cwd = join(project, startedIn ?? '');
        const written = (rules: readonly string[]) => rules.map((rule) => rule.replace('<project>', project).replace('<home>', home));
        return claudeReadingLimits(settingsAnswer({
          userSettings: { deny: written(user) },
          ...(startedIn ? {} : { projectSettings: { deny: written(ofProject) } }),
        }), { cwd, env: { HOME: home, USERPROFILE: home } })!.forbidden;
      });

      expect(leftOut.sort(), JSON.stringify({ user, ofProject }))
        .toEqual(refused === 'all' ? files.sort() : [...refused, ...leftOutToo].sort());
    }
  });

  it('is nothing for a rule about another tool', () => {
    const answer = settingsAnswer({ userSettings: { deny: ['Edit(secrets)', 'Bash(cat *)', 'ReadMcpResource', 'Read()'] } });
    expect(claudeReadingLimits(answer, { cwd: '/p', env: { HOME: '/h' } })).toEqual({ forbidden: [], onlyRunFolder: false });
  });

  it('counts the user’s own rules from the folder their settings are in', () => {
    const answer = settingsAnswer({ userSettings: { deny: ['Read(/x)'] }, localSettings: { deny: ['Read(/x)'] } });
    expect(claudeReadingLimits(answer, { cwd: '/p', env: { HOME: '/h', CLAUDE_CONFIG_DIR: '/elsewhere' } })?.forbidden)
      .toEqual([{ base: '/elsewhere', pattern: '/x' }, { base: '/p', pattern: '/x' }]);
  });

  it('is all but the folder of the run where any settings block reading outside it', () => {
    const answer = settingsAnswer({
      userSettings: { blockReadsOutsideWorkingDirectories: true },
      projectSettings: { blockReadsOutsideWorkingDirectories: false },
    });
    expect(claudeReadingLimits(answer, { cwd: '/p', env: { HOME: '/h' } })).toEqual({ forbidden: [], onlyRunFolder: true });
  });

  it('cannot be told from an answer of another form', () => {
    const oddRules = { sources: [{ source: 'userSettings', settings: { permissions: { deny: 'Read(x)' } } }] };
    for (const answer of [undefined, null, {}, { sources: {} }, oddRules]) {
      expect(claudeReadingLimits(answer, { cwd: '/p', env: { HOME: '/h' } }), JSON.stringify(answer)).toBeNull();
    }
  });
});
