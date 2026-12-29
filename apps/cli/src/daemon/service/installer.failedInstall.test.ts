import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { withConfiguredDaemonTestHome, writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { installDaemonService } from './installer';
import { resolveLaunchAgentPlistPath, resolveSystemdUserUnitPath } from './plan';

const SERVICE_MANAGERS = {
  linux: {
    program: 'systemctl',
    resolveDefinitionPath: resolveSystemdUserUnitPath,
    earlierDefinition: ['.config', 'systemd', 'user', 'piggercode-daemon.service'],
  },
  darwin: {
    program: 'launchctl',
    resolveDefinitionPath: resolveLaunchAgentPlistPath,
    earlierDefinition: ['Library', 'LaunchAgents', 'com.piggercode.cli.daemon.plist'],
  },
} as const;

/** A stand-in for the service manager: it notes what it is asked and refuses the word `refused` holds. */
async function withServiceManager(run: (computer: Readonly<{
  install: (autostart?: 'at-login' | 'on-demand') => Promise<void>;
  definitionPath: string;
  earlierDefinitionPath: string;
  refuse: (word: string | null) => void;
  asked: () => string[];
}>) => Promise<void>, platform: keyof typeof SERVICE_MANAGERS = 'linux'): Promise<void> {
  const manager = SERVICE_MANAGERS[platform];
  await withConfiguredDaemonTestHome({ prefix: 'service-failed-install-', env: { PATH: '' } }, async ({ homeDir }) => {
    await writeDaemonSettingsFixture(homeDir);
    const bin = join(homeDir, 'bin');
    const log = join(homeDir, 'asked');
    const refused = join(homeDir, 'refused');
    mkdirSync(bin);
    writeFileSync(join(bin, manager.program), [
      '#!/bin/sh',
      `echo "$*" >> '${log}'`,
      `word=$(/bin/cat '${refused}' 2>/dev/null)`,
      '[ "$1" = --user ] && shift',
      'if [ -n "$word" ] && [ "$1" = "$word" ]; then echo "Failed to $word unit: Access denied" >&2; exit 1; fi',
      '',
    ].join('\n'));
    chmodSync(join(bin, manager.program), 0o755);
    process.env.PATH = bin;
    const options = {
      platform, uid: 123, userHomeDir: homeDir, happierHomeDir: homeDir,
      channel: 'stable', targetMode: 'default-following', instanceId: 'default',
      serverUrl: 'https://relay.example.test', webappUrl: 'https://relay.example.test', publicServerUrl: 'https://relay.example.test',
      nodePath: process.execPath, entryPath: process.argv[1],
    } as const;
    await run({
      install: async (autostart) => await installDaemonService({
        ...options, ...(autostart ? { autostart } : {}), commandFailureMode: 'strict',
      }),
      definitionPath: manager.resolveDefinitionPath({
        userHomeDir: homeDir, instanceId: 'default', channel: 'stable', targetMode: 'default-following',
      }),
      earlierDefinitionPath: join(homeDir, ...manager.earlierDefinition),
      refuse: (word) => word ? writeFileSync(refused, word) : rmSync(refused),
      asked: () => readFileSync(log, 'utf8').trim().split('\n'),
    });
  });
}

// The definition is what tells every later command that this computer has a background service.
describe.skipIf(process.platform === 'win32')('an installation the service manager refuses', () => {
  it.each(['enable', 'restart'])('leaves nothing of a first one that fails at "%s", so that the next one runs in full', async (step) => {
    await withServiceManager(async ({ install, definitionPath, refuse, asked }) => {
      refuse(step);
      await expect(install()).rejects.toThrow(`Failed to ${step} unit`);
      expect(existsSync(definitionPath)).toBe(false);
      expect(asked()).toContain('--user disable --now piggercode-daemon.default.service');

      refuse(null);
      await install();
      expect(existsSync(definitionPath)).toBe(true);
      expect(asked().slice(-2)).toEqual([
        '--user enable piggercode-daemon.default.service',
        '--user restart piggercode-daemon.default.service',
      ]);
    });
  });

  it.each(['linux', 'darwin'] as const)('takes back only what it made: a file under the earlier name stays (%s)', async (platform) => {
    await withServiceManager(async ({ install, definitionPath, earlierDefinitionPath, refuse }) => {
      mkdirSync(dirname(earlierDefinitionPath), { recursive: true });
      writeFileSync(earlierDefinitionPath, 'made by somebody else');
      refuse('enable');

      await expect(install()).rejects.toThrow('Failed to enable unit');

      expect(existsSync(definitionPath)).toBe(false);
      expect(readFileSync(earlierDefinitionPath, 'utf8')).toBe('made by somebody else');
    }, platform);
  });

  it('keeps a service that was installed before', async () => {
    await withServiceManager(async ({ install, definitionPath, refuse, asked }) => {
      await install();
      refuse('disable');

      await expect(install('on-demand')).rejects.toThrow('Failed to disable unit');

      expect(existsSync(definitionPath)).toBe(true);
      expect(asked()).not.toContain('--user disable --now piggercode-daemon.default.service');
    });
  });
});
