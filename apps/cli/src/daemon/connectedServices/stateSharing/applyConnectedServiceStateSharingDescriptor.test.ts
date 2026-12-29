import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ConnectedServiceStateSharingDescriptor } from '@/backends/types';
import { describe, expect, it } from 'vitest';

import { applyConnectedServiceStateSharingDescriptor } from './applyConnectedServiceStateSharingDescriptor';

function createDescriptor(params: Readonly<{
  configEntries?: ConnectedServiceStateSharingDescriptor['config']['entries'];
  stateEntries?: ConnectedServiceStateSharingDescriptor['state']['entries'];
}> = {}): ConnectedServiceStateSharingDescriptor {
  return {
    providerId: 'codex',
    config: { entries: params.configEntries ?? [] },
    state: {
      supported: true,
      entries: params.stateEntries ?? [],
      symlinkUnavailableDegradePolicy: 'degrade_to_isolated',
    },
  };
}

describe('applyConnectedServiceStateSharingDescriptor', () => {
  it('keeps unchanged copied config and shared links in place across repeated preparation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-repeat-'));
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    try {
      await mkdir(join(sourceRoot, 'sessions'), { recursive: true });
      await mkdir(join(sourceRoot, 'skills'), { recursive: true, mode: 0o700 });
      await writeFile(join(sourceRoot, 'config.toml'), 'model = "same"\n');
      await writeFile(join(sourceRoot, 'settings.json'), '{}\n');
      await writeFile(join(sourceRoot, 'skills', 'review.md'), '# Review\n');
      const input = {
        descriptor: createDescriptor({
          configEntries: [{ path: 'config.toml', mode: 'force_copied' }, { path: 'skills', mode: 'force_copied' }, { path: 'settings.json', mode: 'linked_or_copied' }],
          stateEntries: ['sessions'],
        }),
        sourceRoot,
        targetRoot,
        configMode: 'copied', requestedStateMode: 'shared', effectiveStateMode: 'shared',
      } as const;
      const first = await applyConnectedServiceStateSharingDescriptor(input);
      expect((await lstat(join(targetRoot, 'skills'))).mode & 0o777).toBe((await lstat(join(sourceRoot, 'skills'))).mode & 0o777);
      const configPath = join(targetRoot, 'config.toml');
      const skillPath = join(targetRoot, 'skills', 'review.md');
      await utimes(configPath, 1234, 1234);
      await utimes(skillPath, 1234, 1234);
      const before = await Promise.all([lstat(configPath), lstat(skillPath), lstat(join(targetRoot, 'sessions')), lstat(join(targetRoot, 'settings.json'))]);
      await applyConnectedServiceStateSharingDescriptor({ ...input, existingManifest: first.manifest });
      const after = await Promise.all([lstat(configPath), lstat(skillPath), lstat(join(targetRoot, 'sessions')), lstat(join(targetRoot, 'settings.json'))]);
      expect(after.map((entry) => entry.ino)).toEqual(before.map((entry) => entry.ino));
      expect(after.slice(0, 2).map((entry) => entry.mtimeMs)).toEqual(before.slice(0, 2).map((entry) => entry.mtimeMs));
      expect((await readdir(targetRoot)).filter((entry) => entry.includes('.local-'))).toEqual([]);
      await writeFile(join(sourceRoot, 'config.toml'), 'model = "updated"\n');
      await rm(join(sourceRoot, 'skills', 'review.md'));
      await writeFile(join(sourceRoot, 'skills', 'new.md'), '# New\n');
      await applyConnectedServiceStateSharingDescriptor({ ...input, existingManifest: first.manifest });
      await expect(readFile(configPath, 'utf8')).resolves.toBe('model = "updated"\n');
      expect(await readdir(join(targetRoot, 'skills'))).toEqual(['new.md']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('preserves real isolated state recorded by an earlier manifest and imports it before sharing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-private-'));
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    try {
      await mkdir(join(sourceRoot, 'sessions'), { recursive: true });
      await mkdir(join(targetRoot, 'sessions'), { recursive: true });
      await writeFile(join(targetRoot, 'sessions', 'private.jsonl'), '{"id":"private"}\n');
      const input = {
        descriptor: createDescriptor({ stateEntries: ['sessions'] }),
        sourceRoot,
        targetRoot,
        configMode: 'isolated', requestedStateMode: 'isolated', effectiveStateMode: 'isolated',
        existingManifest: {
          v: 1, requestedStateMode: 'shared', effectiveStateMode: 'shared', lastSyncAtMs: 0,
          configEntries: [], stateEntries: ['sessions'], sessionFileMappings: [], diagnostics: [],
        },
      } as const;
      const isolated = await applyConnectedServiceStateSharingDescriptor(input);
      await expect(readFile(join(targetRoot, 'sessions', 'private.jsonl'), 'utf8')).resolves.toBe('{"id":"private"}\n');
      await applyConnectedServiceStateSharingDescriptor({
        ...input, requestedStateMode: 'shared', effectiveStateMode: 'shared', existingManifest: isolated.manifest,
        sessionImportRoots: [{ sourceRoot: join(targetRoot, 'sessions'), destinationRoot: join(sourceRoot, 'sessions') }],
      });
      await expect(readFile(join(sourceRoot, 'sessions', 'private.jsonl'), 'utf8')).resolves.toBe('{"id":"private"}\n');
      expect((await lstat(join(targetRoot, 'sessions'))).isSymbolicLink()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['shared', 'isolated'] as const)('prepares only the settings when the state is to stay as it is, whatever is now chosen for it: %s', async (chosen) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-left-'));
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    try {
      await mkdir(join(sourceRoot, 'sessions'), { recursive: true });
      await mkdir(join(sourceRoot, 'memories'), { recursive: true });
      await mkdir(join(targetRoot, 'memories'), { recursive: true });
      await writeFile(join(sourceRoot, 'config.toml'), 'model = "new"\n');
      await writeFile(join(targetRoot, 'config.toml'), 'model = "old"\n');
      await symlink(join(sourceRoot, 'sessions'), join(targetRoot, 'sessions'), 'dir');
      await writeFile(join(targetRoot, 'memories', 'own.md'), '# Own\n');
      const existingManifest = {
        v: 1, requestedStateMode: 'shared', effectiveStateMode: 'shared', lastSyncAtMs: 0,
        configEntries: ['config.toml'], stateEntries: ['sessions'], diagnostics: [],
        sessionFileMappings: [{
          vendorResumeId: 'conversation', sourcePath: null, destinationPath: join(targetRoot, 'sessions', 'conversation.jsonl'),
          importedAtMs: 1, verifiedAtMs: null,
        }],
      } as const;

      const { manifest } = await applyConnectedServiceStateSharingDescriptor({
        descriptor: createDescriptor({
          configEntries: [{ path: 'config.toml', mode: 'force_copied' }],
          stateEntries: ['sessions', 'memories'],
        }),
        sourceRoot,
        targetRoot,
        configMode: 'copied', requestedStateMode: chosen, effectiveStateMode: chosen, leaveState: true,
        existingManifest,
        prepareSharedStateSource: async () => { throw new Error('No state is to be prepared'); },
      });

      expect(await readFile(join(targetRoot, 'config.toml'), 'utf8')).toBe('model = "new"\n');
      expect((await lstat(join(targetRoot, 'sessions'))).isSymbolicLink()).toBe(true);
      expect((await lstat(join(targetRoot, 'memories'))).isDirectory()).toBe(true);
      expect(await readFile(join(targetRoot, 'memories', 'own.md'), 'utf8')).toBe('# Own\n');
      expect(manifest).toEqual({ ...existingManifest, lastSyncAtMs: expect.any(Number) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rewrites a settings file of the home\'s own where it lies, and only that', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-own-config-'));
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    try {
      await mkdir(sourceRoot, { recursive: true });
      await mkdir(targetRoot, { recursive: true });
      await writeFile(join(sourceRoot, 'config.toml'), 'native');
      await writeFile(join(sourceRoot, 'linked.toml'), 'native');
      await writeFile(join(targetRoot, 'config.toml'), 'own');
      await symlink(join(sourceRoot, 'linked.toml'), join(targetRoot, 'linked.toml'));
      const clean = (content: string) => `cleaned ${content}`;

      const { manifest } = await applyConnectedServiceStateSharingDescriptor({
        descriptor: createDescriptor({
          configEntries: ['config.toml', 'linked.toml', 'missing.toml'].map((path) => ({ path, mode: 'force_copied' })),
        }),
        sourceRoot,
        targetRoot,
        configMode: 'isolated', requestedStateMode: 'isolated', effectiveStateMode: 'isolated',
        ownConfigTransformByEntry: { 'config.toml': clean, 'linked.toml': clean, 'missing.toml': clean },
      });

      expect(await readdir(targetRoot)).toEqual(['config.toml']);
      expect(await readFile(join(targetRoot, 'config.toml'), 'utf8')).toBe('cleaned own');
      expect(await readFile(join(sourceRoot, 'linked.toml'), 'utf8')).toBe('native');
      // It stays the home's own: no later choice of shared settings takes it for a copy.
      expect(manifest.configEntries).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses to prepare a home from itself', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-itself-'));
    try {
      await expect(applyConnectedServiceStateSharingDescriptor({
        descriptor: createDescriptor(),
        sourceRoot: root,
        targetRoot: root,
        configMode: 'isolated', requestedStateMode: 'isolated', effectiveStateMode: 'isolated',
      })).rejects.toThrow(/sourceRoot/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('leaves private state visible when the native shared source does not exist', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-missing-source-'));
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    try {
      await mkdir(join(targetRoot, 'sessions'), { recursive: true });
      await writeFile(join(targetRoot, 'sessions', 'private.jsonl'), '{"id":"private"}\n');
      const result = await applyConnectedServiceStateSharingDescriptor({
        descriptor: createDescriptor({ stateEntries: ['sessions'] }),
        sourceRoot,
        targetRoot,
        configMode: 'isolated', requestedStateMode: 'shared', effectiveStateMode: 'shared',
      });
      await expect(readFile(join(targetRoot, 'sessions', 'private.jsonl'), 'utf8')).resolves.toBe('{"id":"private"}\n');
      expect((await readdir(targetRoot)).filter((name) => name.startsWith('sessions.local-'))).toEqual([]);
      expect(result.manifest.stateEntries).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('normalizes Windows-joined relative entry names before descriptor matching and materialization', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-relative-separators-'));
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    try {
      await mkdir(join(sourceRoot, 'skills', 'review'), { recursive: true });
      await mkdir(join(sourceRoot, 'sessions', 'project'), { recursive: true });
      await writeFile(join(sourceRoot, 'skills', 'review', 'SKILL.md'), '# Review\n');
      await writeFile(join(sourceRoot, 'sessions', 'project', 'session.jsonl'), '{"id":"shared"}\n');
      const result = await applyConnectedServiceStateSharingDescriptor({
        descriptor: createDescriptor({
          configEntries: [{ path: 'skills', mode: 'force_copied' }],
          stateEntries: ['sessions/project'],
        }),
        sourceRoot,
        targetRoot,
        configEntryNames: ['skills\\review'],
        configMode: 'copied', requestedStateMode: 'shared', effectiveStateMode: 'shared',
      });
      await expect(readFile(join(targetRoot, 'skills', 'review', 'SKILL.md'), 'utf8')).resolves.toBe('# Review\n');
      await expect(readFile(join(targetRoot, 'sessions', 'project', 'session.jsonl'), 'utf8')).resolves.toBe('{"id":"shared"}\n');
      expect(result.manifest.configEntries).toEqual(['skills/review']);
      expect(result.manifest.stateEntries).toEqual(['sessions/project']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('materializes descriptor entries and emits extended manifest metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-descriptor-'));
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    try {
      await mkdir(sourceRoot, { recursive: true });
      await mkdir(targetRoot, { recursive: true });
      await writeFile(join(sourceRoot, 'config.toml'), 'model = "gpt-5.3-codex"\n');
      await writeFile(join(sourceRoot, 'session_index.jsonl'), '{"id":"source"}\n');

      const result = await applyConnectedServiceStateSharingDescriptor({
        descriptor: createDescriptor({
          configEntries: [{ path: 'config.toml', mode: 'linked_or_copied' }],
          stateEntries: ['session_index.jsonl'],
        }),
        sourceRoot,
        targetRoot,
        configMode: 'copied',
        requestedStateMode: 'shared',
        effectiveStateMode: 'shared',
      });

      await expect(readFile(join(targetRoot, 'config.toml'), 'utf8')).resolves.toBe('model = "gpt-5.3-codex"\n');
      await expect(readFile(join(targetRoot, 'session_index.jsonl'), 'utf8')).resolves.toBe('{"id":"source"}\n');
      expect(result.diagnostics).toEqual([]);
      expect(result.manifest).toMatchObject({
        v: 1,
        requestedStateMode: 'shared',
        effectiveStateMode: 'shared',
        configEntries: ['config.toml'],
        stateEntries: ['session_index.jsonl'],
        sessionFileMappings: [],
        diagnostics: [],
      });
      expect(result.manifest.lastSyncAtMs).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses a source inside the home that is prepared', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-descriptor-invariant-'));
    const targetRoot = join(root, 'target');
    const nestedSource = join(targetRoot, 'native-source');
    try {
      await mkdir(nestedSource, { recursive: true });
      await writeFile(join(nestedSource, 'config.toml'), 'model = "nested"\n');

      await expect(applyConnectedServiceStateSharingDescriptor({
        descriptor: createDescriptor({
          configEntries: [{ path: 'config.toml', mode: 'force_copied' }],
        }),
        sourceRoot: nestedSource,
        targetRoot,
        configMode: 'copied',
        requestedStateMode: 'isolated',
        effectiveStateMode: 'isolated',
      })).rejects.toThrow('sourceRoot must not be nested under targetRoot');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('applies declarative rewrite_toml transform and force_copied mode for config entries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-descriptor-transform-'));
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    try {
      await mkdir(sourceRoot, { recursive: true });
      await mkdir(targetRoot, { recursive: true });
      await writeFile(
        join(sourceRoot, 'config.toml'),
        [
          'model = "gpt-5.3-codex"',
          'model_context_window = 9223372036854775807',
          'cli_auth_credentials_store = "keyring"',
          '',
          '[features]',
          'multi_agent = true',
          '',
        ].join('\n'),
      );

      const result = await applyConnectedServiceStateSharingDescriptor({
        descriptor: {
          ...createDescriptor({
            configEntries: [{ path: 'config.toml', mode: 'force_copied' }],
          }),
          transforms: [
            {
              entry: 'config.toml',
              kind: 'rewrite_toml',
              spec: {
                setStringValues: {
                  cli_auth_credentials_store: 'file',
                },
              },
            },
          ],
        },
        sourceRoot,
        targetRoot,
        configMode: 'linked',
        requestedStateMode: 'isolated',
        effectiveStateMode: 'isolated',
      });

      expect(result.manifest.configEntries).toEqual(['config.toml']);
      const stat = await lstat(join(targetRoot, 'config.toml'));
      expect(stat.isSymbolicLink()).toBe(false);
      const transformed = await readFile(join(targetRoot, 'config.toml'), 'utf8');
      expect(transformed).toContain('cli_auth_credentials_store = "file"');
      expect(transformed).toContain('model_context_window = 9223372036854775807');
      expect(transformed).not.toContain('cli_auth_credentials_store = "keyring"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('copies config directories while skipping dangling symlinks inside them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-state-sharing-descriptor-dangling-'));
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    const sharedSkillsRoot = join(root, 'shared-skills');
    try {
      await mkdir(join(sourceRoot, 'skills'), { recursive: true });
      await mkdir(sharedSkillsRoot, { recursive: true });
      await mkdir(targetRoot, { recursive: true });
      await writeFile(join(sharedSkillsRoot, 'reviewer.md'), '# Reviewer\n');
      await symlink(join(sharedSkillsRoot, 'reviewer.md'), join(sourceRoot, 'skills', 'reviewer.md'));
      await symlink(join(root, 'missing-skill.md'), join(sourceRoot, 'skills', 'missing.md'));

      const result = await applyConnectedServiceStateSharingDescriptor({
        descriptor: createDescriptor({
          configEntries: [{ path: 'skills', mode: 'force_copied' }],
        }),
        sourceRoot,
        targetRoot,
        configMode: 'copied',
        requestedStateMode: 'isolated',
        effectiveStateMode: 'isolated',
      });

      expect(result.manifest.configEntries).toEqual(['skills']);
      await expect(readFile(join(targetRoot, 'skills', 'reviewer.md'), 'utf8')).resolves.toBe('# Reviewer\n');
      await expect(lstat(join(targetRoot, 'skills', 'reviewer.md'))).resolves.toMatchObject({
        isSymbolicLink: expect.any(Function),
      });
      expect((await lstat(join(targetRoot, 'skills', 'reviewer.md'))).isSymbolicLink()).toBe(false);
      await expect(lstat(join(targetRoot, 'skills', 'missing.md'))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
