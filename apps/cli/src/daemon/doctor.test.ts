import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { withTempDirSync } from '@/testkit/fs/tempDir';
import { classifyHappyProcess } from './doctor';

const cliPackage = JSON.stringify({ name: '@piggercode/cli' });

function withFiles(files: Readonly<Record<string, string>>, run: (dir: string) => void): void {
  withTempDirSync('piggercode-whose-program-', (dir) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    run(dir);
  });
}

describe('classifyHappyProcess: the folder around the entry', () => {
  it.each<[string, Readonly<Record<string, string>>, string]>([
    ['another project with the same file name', { 'other/package.json': '{"name":"other"}' }, 'other/dist/index.mjs'],
    ['a project without a package file', {}, 'other/dist/index.mjs'],
    ['a project beside a checkout of this one', { 'other/piggercode/README.md': '' }, 'other/dist/index.mjs'],
    ['a folder whose name only ends like that', {}, 'other/my-dist/index.mjs'],
    ['the project this one comes from', { 'original/versions/1/happier': '' }, 'original/versions/1/package-dist/index.mjs'],
    ['another project run from its source', { 'other/apps/cli/package.json': '{"name":"other"}' }, 'other/apps/cli/src/index.ts'],
  ])('leaves %s alone', (_case, files, entry) => {
    withFiles({ ...files, [entry]: '' }, (dir) => {
      const proc = { pid: 123, name: 'node' };
      expect(classifyHappyProcess({ ...proc, cmd: `/usr/bin/node --import tsx ${join(dir, entry)} daemon start` })).toBeNull();
      expect(classifyHappyProcess({ ...proc, cmd: `/usr/bin/node --import tsx "${join(dir, entry)}" run --started-by daemon` })).toBeNull();
      const [folder, relative] = [join(dir, dirname(dirname(entry))), entry.split('/').slice(-2).join('/')];
      expect(classifyHappyProcess({ ...proc, cwd: folder, cmd: `node ${relative} daemon start` })).toBeNull();
      expect(classifyHappyProcess({ ...proc, cwd: folder, cmd: `node ./${relative} daemon start` })).toBeNull();
    });
  });

  it.each([
    ['a program that cannot be found', '/usr/bin/node /gone/dist/index.mjs daemon start', true],
    ['a program in a folder that nobody knows', 'node dist/index.mjs daemon start', true],
    ['a command that only names the package', 'grep -r "daemon start" node_modules/@piggercode/cli', true],
    ['an installed version that an update removed', '/usr/bin/node /home/my name/.piggercode/cli/versions/1/package-dist/index.mjs daemon start', undefined],
    ['another script that is given such a version', '/usr/bin/node /other.js /home/u/.piggercode/cli/versions/1/package-dist/index.mjs daemon start', true],
  ])('says of %s whether it can tell whose it is', (_case, cmd, ownerUnknown) => {
    const found = classifyHappyProcess({ pid: 123, name: 'node', cmd });
    expect(found?.type).toBe('daemon');
    expect(found?.ownerUnknown).toBe(ownerUnknown);
  });

  it.each<[string, Readonly<Record<string, string>>, string]>([
    ['an installed version', { 'my home/cli/versions/1/piggercode': '' }, 'my home/cli/versions/1/package-dist/index.mjs'],
    ['a checkout', { 'checkout/apps/cli/package.json': cliPackage }, 'checkout/apps/cli/dist/index.mjs'],
    ['a checkout run from its source', { 'checkout/apps/cli/package.json': cliPackage }, 'checkout/apps/cli/src/index.ts'],
  ])('knows %s', (_case, files, entry) => {
    withFiles({ ...files, [entry]: '' }, (dir) => {
      const found = classifyHappyProcess({ pid: 123, name: 'node', cwd: '/', cmd: `/usr/bin/node --no-warnings --import tsx ${join(dir, entry)} daemon start` });
      expect(found?.type).toMatch(/daemon$/);
      expect(found).not.toHaveProperty('ownerUnknown');
    });
  });

  it('takes no word of what PiggerCode was started with for its entry', () => {
    withFiles({ 'dist/index.mjs': '' }, (dir) => {
      const cmd = `/home/u/.piggercode/cli/versions/1/piggercode claude --started-by daemon --about ${dir}/dist/index.mjs`;
      expect(classifyHappyProcess({ pid: 123, name: 'piggercode', cmd })).toEqual({ pid: 123, command: cmd, type: 'daemon-spawned-session' });
    });
  });

  it.each([
    ['an editor', 'vim', (entry: string) => `vim +/daemon start ${entry}`],
    ['another script', 'node', (entry: string) => `/usr/bin/node other.js ${entry} daemon start`],
    ['code of its own', 'node', (entry: string) => `/usr/bin/node -e 1 ${entry} daemon start`],
    ['a program that is given a host', 'timeout', (entry: string) => `timeout 9 /usr/bin/node ${entry} daemon start`],
  ])('does not take %s that names the entry for PiggerCode', (_case, name, command) => {
    withFiles({ 'checkout/package.json': cliPackage, 'checkout/bin/piggercode.mjs': '' }, (dir) => {
      const cmd = command(join(dir, 'checkout/bin/piggercode.mjs'));
      expect(classifyHappyProcess({ pid: 123, name, cwd: '/', cmd })?.ownerUnknown).toBe(true);
    });
  });
});

describe('classifyHappyProcess', () => {
  it('should ignore unrelated processes with "happy" in the name', () => {
    const res = classifyHappyProcess({ pid: 123, name: 'happy-hour', cmd: 'happy-hour --serve' });
    expect(res).toBeNull();
  });

  it('should detect a daemon process started from dist', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'node',
      cmd: '/usr/bin/node /repo/dist/index.mjs daemon start-sync',
    });
    expect(res).not.toBeNull();
    expect(res!.type).toBe('daemon');
  });

  it('should detect a daemon-spawned session process', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'node',
      cmd: '/usr/bin/node /repo/dist/index.mjs --started-by daemon',
    });
    expect(res).not.toBeNull();
    expect(res!.type).toBe('daemon-spawned-session');
  });

  it('should detect a daemon-spawned session process from package-dist when ps-list reports MainThread', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'MainThread',
      cmd: '/usr/bin/node /repo/cli-preview/versions/0.2.4/package-dist/index.mjs codex --happy-starting-mode remote --started-by daemon',
    });
    expect(res).not.toBeNull();
    expect(res!.type).toBe('daemon-spawned-session');
  });

  it('should detect a daemon-spawned dev session when ps reports the full node executable path', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: '/Users/leeroy/.local/share/fnm/node-versions/v22.22.1/installation/bin/node',
      cmd: '/Users/leeroy/.local/share/fnm/node-versions/v22.22.1/installation/bin/node --no-warnings --no-deprecation --import /repo/node_modules/tsx/dist/esm/index.mjs /repo/apps/cli/src/index.ts codex --happy-starting-mode remote --started-by daemon',
    });
    expect(res).not.toBeNull();
    expect(res!.type).toBe('dev-daemon-spawned');
  });

  it('should detect a packaged Windows daemon-spawned session process when ps-list reports piggercode.exe', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'piggercode.exe',
      cmd: 'C:\\hq\\windetachedfix-007\\happier-v0.2.4-windows-x64\\piggercode.exe C:\\hq\\windetachedfix-007\\happier-v0.2.4-windows-x64\\package-dist\\index.mjs codex --happy-starting-mode remote --started-by daemon --existing-session session-123',
    });
    expect(res).not.toBeNull();
    expect(res!.type).toBe('daemon-spawned-session');
  });

  it('should detect a dev daemon started from tsx', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'node',
      cmd: '/usr/bin/node /repo/apps/cli/node_modules/.bin/tsx /repo/apps/cli/src/index.ts daemon start-sync',
    });
    expect(res).not.toBeNull();
    expect(res!.type).toBe('dev-daemon');
  });

  it('classifies ordinary foreground source runners as sessions without requiring unsafe provider flags', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'node',
      cmd: '/usr/bin/node --import /repo/node_modules/tsx/dist/esm/index.mjs /repo/apps/cli/src/index.ts claude --model sonnet --permission-mode read_only',
    });
    expect(res?.type).toBe('dev-session');
  });

  it('preserves daemon ownership scope extracted from the process environment', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'node',
      cmd: '/usr/bin/node /repo/apps/cli/node_modules/.bin/tsx /repo/apps/cli/src/index.ts daemon start-sync',
      daemonOwnershipEnvironmentVariables: {
        PIGGERCODE_HOME_DIR: '/tmp/happier-stack/cli',
        PIGGERCODE_ACTIVE_SERVER_ID: 'stack_current__id_default',
        PIGGERCODE_DAEMON_LIFECYCLE_SCOPE_ID: 'stack_repo-current__id_default',
      },
    });
    expect(res).not.toBeNull();
    expect(res!.daemonOwnershipEnvironmentVariables).toEqual({
      PIGGERCODE_HOME_DIR: '/tmp/happier-stack/cli',
      PIGGERCODE_ACTIVE_SERVER_ID: 'stack_current__id_default',
      PIGGERCODE_DAEMON_LIFECYCLE_SCOPE_ID: 'stack_repo-current__id_default',
    });
  });

  it('should detect a daemon-spawned source snapshot session started through the tsx import hook', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'node',
      cmd: '/usr/bin/node --preserve-symlinks --preserve-symlinks-main --import /repo/node_modules/tsx/dist/esm/index.mjs /repo/.project/tmp/cli-dist-snapshot/src/index.ts claude --happy-starting-mode remote --started-by daemon',
    });
    expect(res).not.toBeNull();
    expect(res!.type).toBe('dev-daemon-spawned');
  });

  it('should detect daemon-spawned sessions from versioned CLI update source snapshots', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'node',
      cmd: '/usr/bin/node --preserve-symlinks --preserve-symlinks-main --import /repo/node_modules/tsx/dist/esm/index.mjs /repo/.project/logs/e2e/run/cli-update-continuity/cli-update-from/src/index.ts claude --happy-starting-mode remote --started-by daemon',
    });
    expect(res).not.toBeNull();
    expect(res!.type).toBe('dev-daemon-spawned');
  });

  it('should detect daemon-spawned snapshot sessions launched without tsx import hook', () => {
    const res = classifyHappyProcess({
      pid: 123,
      name: 'node',
      cmd: '/usr/bin/node /repo/.project/tmp/cli-dist-snapshot/src/index.ts claude --happy-starting-mode remote --started-by daemon',
    });
    expect(res).not.toBeNull();
    expect(res!.type).toBe('daemon-spawned-session');
  });
});
