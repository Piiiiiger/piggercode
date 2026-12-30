import { describe, expect, it } from 'vitest';

import { filesLeftOutOfSearch } from '@/agent/executionRuns/sharedFolderSearch/searchedFiles.testkit';

import { forbiddenByAgyRules } from './forbiddenByAgyRules';

const FILES = [
  '.env', 'a/.env', 'a/[id].txt', 'a/b/c.txt', 'a/b/top.key', 'a/notes.txt', 'a/secrets/x.txt', 'a/top.key',
  'docs/deep/y.md', 'docs/x.md', 'notes.txt', 'secrets/x.txt',
];

type Refused = Readonly<{
  /** `permissions.deny` of the run, for the project outside agy's workspace. */
  deny: readonly string[];
  /** The files agy's read_file refused. */
  refused: readonly string[];
  /** Left out although agy reads them: it takes a `~` and `*` as they stand, and whoever wrote them meant more. */
  leftOutToo?: readonly string[];
}>;

/** Recorded with agy 1.6.4. */
const RECORDED: readonly Refused[] = [
  { deny: ['read_file(<project>/docs)', 'read_file(~/code/proj/notes.txt)'], refused: ['docs/deep/y.md', 'docs/x.md'], leftOutToo: ['notes.txt'] },
  { deny: ['read_file(<project>/**/*.key)', 'read_file(<project>/a/*.txt)'], refused: [], leftOutToo: ['a/[id].txt', 'a/b/top.key', 'a/notes.txt', 'a/top.key'] },
  { deny: ['read_file(*)'], refused: FILES },
  { deny: ['read_file(<project>/a/)', 'read_file(<project>/notes)', 'read_file(docs)'], refused: FILES.filter((file) => file.startsWith('a/')) },
];

describe('what agy’s read_file rules keep out of a search', () => {
  it('is what agy itself refuses to read', async () => {
    for (const { deny, refused, leftOutToo = [] } of RECORDED) {
      const leftOut = await filesLeftOutOfSearch(FILES, ({ home, project }) =>
        forbiddenByAgyRules(deny.map((rule) => rule.replace('<project>', project)), home));

      expect(leftOut.sort(), JSON.stringify(deny)).toEqual([...refused, ...leftOutToo].sort());
    }
  });

  it('is a pattern that counts from nowhere at any depth, though agy itself takes no patterns', async () => {
    const leftOut = await filesLeftOutOfSearch(FILES, ({ home }) => forbiddenByAgyRules(['read_file(**/.env)', 'read_file(*.key)'], home));

    expect(leftOut.sort()).toEqual(['.env', 'a/.env', 'a/b/top.key', 'a/top.key']);
  });

  it('is a name with special characters too, and nothing for a rule about another tool', () => {
    const [literal] = forbiddenByAgyRules(['read_file(/p/[id] {x}.txt)'], '/h');

    expect(literal).toEqual({ base: '/', pattern: '/p/\\[id\\]\\ \\{x\\}.txt' });
    expect(forbiddenByAgyRules(['write_file(*)', 'command(*)', 'read_file(docs)'], '/h')).toEqual([]);
  });
});
