import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ensureInstalledCliStatuslineLauncher,
  installVersionedPayload,
  promoteVersionedPayload,
  pruneRetainedVersions,
  resolveFirstPartyInstallLayout,
  resolveInstalledCliStatuslineLauncherPath,
  resolveJunctionFreeCurrentPath,
  writeInstalledVersionMarker,
} from './index.js';

async function createStatuslinePayload(rootDir: string, versionId: string): Promise<string> {
  const payloadRoot = join(rootDir, `payload-${versionId}`);
  const statuslineDir = join(payloadRoot, 'package-dist', 'terminal', 'statusline');
  await mkdir(statuslineDir, { recursive: true });
  await writeFile(join(payloadRoot, 'piggercode'), `binary-${versionId}`, 'utf8');
  await writeFile(
    join(payloadRoot, 'package-dist', 'index.mjs'),
    `export default ${JSON.stringify(versionId)};\n`,
    'utf8',
  );
  await writeFile(
    join(statuslineDir, 'cliStatuslineEntrypoint.mjs'),
    [
      'export async function runCliStatuslineEntrypoint(argv) {',
      '  const mode = (argv[0] ?? "").trim();',
      '  if (mode === "throw-test") {',
      `    throw new Error("boom-from-${versionId}");`,
      '  }',
      '  if (mode === "cwd-env-probe" || mode === "__refresh-claude-quota") {',
      '    process.stdout.write(JSON.stringify({',
      '      cwd: process.cwd(),',
      '      home: process.env.PIGGERCODE_HOME_DIR ?? null,',
      '      claude: process.env.CLAUDE_CONFIG_DIR ?? null,',
      '      rawClaude: process.env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR ?? null,',
      '      codex: process.env.CODEX_HOME ?? null,',
      '      xdg: process.env.XDG_CACHE_HOME ?? null,',
      '      arg1: argv[1] ?? null,',
      '    }) + "\\n");',
      '    return;',
      '  }',
      `  process.stdout.write(\`panel:${versionId}:\${mode}\\n\`);`,
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  return payloadRoot;
}

describe('statuslineLauncher & protected version pruning', () => {
  it('writes junction-free statusline.mjs that tracks upgrades across pruned versions and handles fail-open/fail-fast modes', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'piggercode-statusline-launcher-'));
    const env = { ...process.env, PIGGERCODE_HOME_DIR: homeDir };

    try {
      await installVersionedPayload({
        componentId: 'happier-cli',
        versionId: '0.3.58',
        payloadRoot: await createStatuslinePayload(homeDir, '0.3.58'),
        processEnv: env,
      });

      const launcherPath = resolveInstalledCliStatuslineLauncherPath({ processEnv: env });
      expect(launcherPath).toBe(join(homeDir, 'cli', 'statusline.mjs'));
      expect(existsSync(launcherPath)).toBe(true);

      const runLauncher = (args: string[], extraEnv: Record<string, string> = {}) =>
        spawnSync(process.execPath, ['--no-warnings', '--no-deprecation', launcherPath, ...args], {
          env: { ...env, ...extraEnv },
          encoding: 'utf8',
          input: '{}',
        });

      const first = runLauncher(['agy']);
      expect(first.status).toBe(0);
      expect(first.stdout).toBe('panel:0.3.58:agy\n');
      expect(first.stderr).toBe('');

      await installVersionedPayload({
        componentId: 'happier-cli',
        versionId: '0.3.59',
        payloadRoot: await createStatuslinePayload(homeDir, '0.3.59'),
        processEnv: env,
      });
      await installVersionedPayload({
        componentId: 'happier-cli',
        versionId: '0.3.60',
        payloadRoot: await createStatuslinePayload(homeDir, '0.3.60'),
        processEnv: env,
      });

      expect(existsSync(join(homeDir, 'cli', 'versions', '0.3.58'))).toBe(false);

      const layout = resolveFirstPartyInstallLayout({
        componentId: 'happier-cli',
        processEnv: env,
      });
      expect(resolveJunctionFreeCurrentPath(layout)).toBe(join(homeDir, 'cli', 'versions', '0.3.60'));

      const afterPrune = runLauncher(['agy']);
      expect(afterPrune.status).toBe(0);
      expect(afterPrune.stdout).toBe('panel:0.3.60:agy\n');
      expect(afterPrune.stderr).toBe('');

      if (process.platform !== 'win32') {
        const launchSubdir = join(homeDir, 'workspace-subdir');
        await mkdir(launchSubdir, { recursive: true });
        const relHomeDir = join(launchSubdir, '.pc-rel');
        await installVersionedPayload({
          componentId: 'happier-cli',
          processEnv: { ...process.env, PIGGERCODE_HOME_DIR: relHomeDir },
          versionId: '0.3.60',
          payloadRoot: await createStatuslinePayload(homeDir, '0.3.60-rel'),
        });
        const relLauncherPath = join(relHomeDir, 'cli', 'statusline.mjs');
        const fakeHome = join(homeDir, 'fake-user-home');
        await mkdir(fakeHome, { recursive: true });
        const probed = spawnSync(
          process.execPath,
          ['--no-warnings', '--no-deprecation', relLauncherPath, '__refresh-claude-quota', '~/.claude-arg'],
          {
            cwd: launchSubdir,
            env: {
              ...process.env,
              HOME: fakeHome,
              PIGGERCODE_HOME_DIR: ' .pc-rel ',
              CLAUDE_CONFIG_DIR: ' .claude-custom ',
              CODEX_HOME: '~/.codex-tilde',
              XDG_CACHE_HOME: '.xdg-cache',
            },
            encoding: 'utf8',
            input: '{}',
          },
        );
        expect(probed.status).toBe(0);
        expect(JSON.parse(probed.stdout)).toEqual({
          cwd: '/',
          home: relHomeDir,
          claude: join(launchSubdir, '.claude-custom'),
          rawClaude: ' .claude-custom ',
          codex: join(fakeHome, '.codex-tilde'),
          xdg: join(launchSubdir, '.xdg-cache'),
          arg1: join(fakeHome, '.claude-arg'),
        });

        const relErr = spawnSync(
          process.execPath,
          ['--no-warnings', '--no-deprecation', relLauncherPath, 'throw-test'],
          {
            cwd: launchSubdir,
            env: { ...process.env, PIGGERCODE_HOME_DIR: ' .pc-rel ' },
            encoding: 'utf8',
            input: '{}',
          },
        );
        expect(relErr.status).toBe(0);
        expect(existsSync(join(relHomeDir, 'cache', 'statusline', 'statusline-last-error.json'))).toBe(true);
      }

      const runtimeErr = runLauncher(['throw-test']);
      expect(runtimeErr.status).toBe(0);
      expect(runtimeErr.stdout).toBe('');
      expect(runtimeErr.stderr).toBe('');
      const lastErrPath = join(homeDir, 'cache', 'statusline', 'statusline-last-error.json');
      expect(existsSync(lastErrPath)).toBe(true);
      const recorded = JSON.parse(await readFile(lastErrPath, 'utf8')) as { message?: string };
      expect(recorded.message).toMatch(/boom-from-0\.3\.60/);

      const debugErr = runLauncher(['throw-test'], { PIGGERCODE_STATUSLINE_DEBUG: '1' });
      expect(debugErr.status).not.toBe(0);

      await writeInstalledVersionMarker({
        layout,
        marker: 'current',
        versionId: '9.9.9-missing',
      });
      const missingAgy = runLauncher(['agy']);
      expect(missingAgy.status).toBe(0);
      expect(missingAgy.stdout).toBe('');
      expect(missingAgy.stderr).toBe('');

      const missingCodex = runLauncher(['codex']);
      expect(missingCodex.status).toBe(1);
      expect(missingCodex.stdout).toBe('');
      expect(missingCodex.stderr).toMatch(/statusline/i);

      await rm(launcherPath, { force: true });
      expect(await ensureInstalledCliStatuslineLauncher({ processEnv: env })).toBe(launcherPath);
      expect(existsSync(launcherPath)).toBe(true);

      // Does not create empty preview directory when preview channel is not installed.
      expect(await ensureInstalledCliStatuslineLauncher({ channel: 'preview', processEnv: env })).toBeNull();
      expect(existsSync(join(homeDir, 'cli-preview'))).toBe(false);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('preserves protectedVersionIds and ignores hidden .trash directories when listing/pruning', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'piggercode-prune-protected-'));
    const env = { ...process.env, PIGGERCODE_HOME_DIR: homeDir };

    try {
      for (const ver of ['1.0.0', '2.0.0', '3.0.0', '4.0.0']) {
        await promoteVersionedPayload({
          componentId: 'happier-cli',
          processEnv: env,
          versionId: ver,
          stagedPayloadPath: await createStatuslinePayload(homeDir, ver),
        });
      }

      const result = await pruneRetainedVersions({
        componentId: 'happier-cli',
        processEnv: env,
        orderedVersionIdsNewestFirst: ['4.0.0', '3.0.0', '2.0.0', '1.0.0'],
        currentVersionId: '4.0.0',
        previousVersionId: '3.0.0',
        protectedVersionIds: ['1.0.0'],
      });

      expect(result.prunedVersionIds).toEqual(['2.0.0']);
      expect(result.keptVersionIds).toContain('1.0.0');

      const layout = resolveFirstPartyInstallLayout({
        componentId: 'happier-cli',
        processEnv: env,
      });
      const versions = (await readdir(layout.versionsDir)).sort();
      expect(versions).toEqual(['1.0.0', '3.0.0', '4.0.0']);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });
});
