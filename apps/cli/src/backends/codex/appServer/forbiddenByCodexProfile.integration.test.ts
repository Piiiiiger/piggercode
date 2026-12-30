import { describe, expect, it } from 'vitest';

import { filesLeftOutOfSearch } from '@/agent/executionRuns/sharedFolderSearch/searchedFiles.testkit';

import { forbiddenByCodexProfile, readForbiddenFiles } from './forbiddenByCodexProfile';

const FILES = [
  '.env', 'a/.env', 'a/[id].txt', 'a/b/c.txt', 'a/b/top.key', 'a/notes.txt', 'a/secrets/x.txt', 'a/top.key',
  'docs/deep/y.md', 'docs/x.md', 'notes.txt', 'secrets/x.txt',
];
const MORE_FILES = [...FILES, 'a/d.txt', 'a/i.txt', 'a/n.txt', 'a/w*z.txt', 'a/wIz.txt', 'a/x.{key,pem}'];

type Refused = Readonly<{
  /** `permissions.<name>` of the user's settings; the profile `mine` is the default one. */
  profiles: Readonly<Record<string, Readonly<{ extends: string; filesystem: Readonly<Record<string, unknown>> }>>>;
  files: readonly string[];
  /** The files that a command in Codex's sandbox could not read. */
  refused: readonly string[];
  /**
   * Left out although Codex reads them: its patterns heed upper and lower case, hold only for the very path they match
   * and not for what is below it, and are looked for no deeper than `glob_scan_max_depth`.
   */
  leftOutToo?: readonly string[];
}>;

const mine = (filesystem: Readonly<Record<string, unknown>>) => ({ mine: { extends: ':read-only', filesystem } });
const inProject = (rules: Readonly<Record<string, string>>) => mine({ ':workspace_roots': rules });

/** Recorded with Codex 0.180.0. */
const RECORDED: readonly Refused[] = [
  {
    profiles: mine({ '~/code/proj/notes.txt': 'deny', '<project>/docs': 'deny', ':workspace_roots': { '**/*.env': 'deny', secrets: 'deny', 'a/*.key': 'deny' } }),
    files: FILES,
    refused: ['.env', 'a/.env', 'a/top.key', 'docs/deep/y.md', 'docs/x.md', 'notes.txt', 'secrets/x.txt'],
  },
  {
    profiles: inProject({ 'a/*.{key,md}': 'deny', 'a/[id].txt': 'deny', 'doc?': 'deny', 'notes.*': 'deny' }),
    files: FILES,
    refused: ['a/top.key', 'notes.txt'],
    leftOutToo: ['docs/deep/y.md', 'docs/x.md'],
  },
  {
    profiles: mine({ '~/code/*/secrets': 'deny', '~/code/**/c.txt': 'deny', ':workspace_roots': { '[an]*.txt': 'deny', DOCS: 'deny' } }),
    files: FILES,
    refused: ['a/b/c.txt', 'notes.txt'],
    leftOutToo: ['docs/deep/y.md', 'docs/x.md', 'secrets/x.txt'],
  },
  { profiles: inProject({ 'a/[!n].txt': 'deny' }), files: MORE_FILES, refused: ['a/d.txt', 'a/i.txt'] },
  { profiles: inProject({ 'a/[^n].txt': 'deny' }), files: MORE_FILES, refused: ['a/d.txt', 'a/i.txt'] },
  { profiles: inProject({ 'a/w\\*z.txt': 'deny', 'a/x.\\{key,pem\\}': 'deny' }), files: MORE_FILES, refused: ['a/w*z.txt'] },
  { profiles: inProject({ 'a/x.{key,pem}': 'deny' }), files: MORE_FILES, refused: ['a/x.{key,pem}'] },
  { profiles: inProject({ 'a/*.\\{key,pem\\}': 'deny', 'a/i.{txt,md}': 'deny' }), files: MORE_FILES, refused: ['a/x.{key,pem}'] },
  { profiles: inProject({ 'docs/**': 'deny', 'a/b/*': 'deny' }), files: MORE_FILES, refused: ['a/b/c.txt', 'a/b/top.key', 'docs/deep/y.md', 'docs/x.md'] },
  {
    // A profile's own rules count before those of the one it extends.
    profiles: {
      base: { extends: ':read-only', filesystem: { '<project>/docs': 'deny', '<project>/notes.txt': 'deny', ':workspace_roots': { secrets: 'deny', 'a/top.key': 'deny' } } },
      mine: { extends: 'base', filesystem: { '<project>/docs': 'read', ':workspace_roots': { secrets: 'read', 'a/n.txt': 'deny' } } },
    },
    files: MORE_FILES,
    refused: ['a/n.txt', 'a/top.key', 'notes.txt'],
  },
  { profiles: mine({ glob_scan_max_depth: 1, ':workspace_roots': { '**/*.env': 'deny' } }), files: MORE_FILES, refused: ['.env'], leftOutToo: ['a/.env'] },
];

describe('what a Codex permission profile keeps out of a search', () => {
  it('is what Codex itself refuses to read', async () => {
    for (const { profiles, files, refused, leftOutToo = [] } of RECORDED) {
      const leftOut = await filesLeftOutOfSearch(files, ({ home, project }) => {
        const permissions = JSON.parse(JSON.stringify(profiles).replaceAll('<project>', project)) as unknown;
        return forbiddenByCodexProfile(readForbiddenFiles({ default_permissions: 'mine', permissions }), { cwd: project, home }) ?? [];
      });

      expect(leftOut.sort(), JSON.stringify(profiles)).toEqual([...refused, ...leftOutToo].sort());
    }
  });

  it('is handed on as Codex takes it back, which tells a setting that is not made as null', () => {
    const asTold = (filesystem: Readonly<Record<string, unknown>>) => ({
      default_permissions: 'mine',
      permissions: { mine: { description: null, extends: ':read-only', workspace_roots: null, filesystem, network: null } },
    });

    expect(readForbiddenFiles(asTold({ glob_scan_max_depth: null, ':workspace_roots': { private: 'deny' } })))
      .toEqual({ ':workspace_roots': { private: 'deny' } });
    expect(readForbiddenFiles(asTold({ glob_scan_max_depth: 2, '/private': 'deny' })))
      .toEqual({ glob_scan_max_depth: 2, '/private': 'deny' });
  });

  it('is nothing under one of Codex’s own profiles, and not known for a place this version has no word for', () => {
    const at = { cwd: '/p', home: '/h' };

    expect(readForbiddenFiles({ default_permissions: ':workspace', permissions: null })).toEqual({});
    expect(readForbiddenFiles({})).toEqual({});
    expect(forbiddenByCodexProfile({ '/h/.codex/auth.json': 'deny', glob_scan_max_depth: 3 }, at)).toEqual([{ base: '/', pattern: '/h/.codex/auth.json' }]);
    expect(forbiddenByCodexProfile({ ':some_new_place': 'deny' }, at)).toBeNull();
  });
});
