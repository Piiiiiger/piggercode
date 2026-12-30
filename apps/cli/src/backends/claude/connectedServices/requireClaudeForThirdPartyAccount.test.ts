import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { buildConnectedServiceCredentialRecord } from '@piggercode/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getDefaultClaudeCodePath } from '@/backends/claude/sdk/utils';
import { reloadConfiguration } from '@/configuration';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { writeExecutableShim } from '@/testkit/fs/executableShim';

import { materializeClaudeConnectedServiceSelection } from './materializeClaudeConnectedServiceSelection';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const OUTDATED = { failureReason: { code: 'third_party_claude_outdated', params: { version: '2.1.300' } } };
const PATH_INVALID = { failureReason: { code: 'third_party_claude_path_invalid' } };

/** A computer whose `PATH` holds one folder, `bin`, and an account to start Claude on. */
async function computer() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'piggercode-third-party-claude-')));
  roots.push(root);
  const runs = join(root, 'runs');
  /** A stand-in for Claude Code at `path` below the root, which says what version it is. */
  const install = async (path: string, version: string, script = `echo '${version} (Claude Code)'`) => {
    const folder = join(root, path, '..');
    await mkdir(folder, { recursive: true });
    return await writeExecutableShim({ dir: folder, fileName: path.split('/').at(-1)!, contents: `#!/bin/sh\necho "$0 $*" >> '${runs}'\n${script}\n` });
  };
  const prepare = async (env: NodeJS.ProcessEnv = {}, serviceId: 'anthropic' | 'anthropic-compatible' = 'anthropic-compatible') => {
    const record = buildConnectedServiceCredentialRecord({
      now: 1, serviceId, profileId: 'work', kind: 'token',
      token: {
        token: 'account-key', providerAccountId: null, providerEmail: null,
        ...(serviceId === 'anthropic-compatible' ? { endpoint: { baseUrl: 'https://api.example.test/anthropic', model: 'big-model' } } : {}),
      },
    });
    return (await materializeClaudeConnectedServiceSelection({
      activeServerDir: join(root, 'server'),
      serviceId, record, fallbackProfileId: 'work',
      selection: { kind: 'profile', serviceId, profileId: 'work', record },
      processEnv: { HOME: root, PATH: join(root, 'bin'), ...env },
    }))!.env;
  };
  return { root, install, prepare, runs: async () => await readFile(runs, 'utf8').catch(() => '') };
}

describe.skipIf(process.platform === 'win32')('the Claude Code a third-party account gives its key to', () => {
  it.each(['2.1.300', '2.1.358', '3.0.0'])('is %s: it keeps the key from what a project names', async (version) => {
    const { install, prepare } = await computer();
    const program = await install('bin/claude', version);

    expect(await prepare()).toMatchObject({
      PIGGERCODE_CLAUDE_PATH: program, ANTHROPIC_AUTH_TOKEN: 'account-key', CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
    });
  });

  it.each([
    ['an earlier version', '2.1.299', undefined],
    ['one that does not say its version', '', 'echo ready'],
    ['another program with a higher version', '', 'echo 9.0.0'],
    ['one that does not run', '', 'echo "2.1.358 (Claude Code)"; exit 1'],
  ])('is not %s', async (_what, version, script) => {
    const { install, prepare } = await computer();
    await install('bin/claude', version, script);

    await expect(prepare()).rejects.toMatchObject(OUTDATED);
  });

  it('is given time to say its version, whatever is set for other questions to it', async () => {
    vi.stubEnv('PIGGERCODE_VENDOR_CLI_HELP_TIMEOUT_MS', '250');
    reloadConfiguration();
    const { install, prepare } = await computer();
    const program = await install('bin/claude', '2.1.358', "/bin/sleep 1; echo '2.1.358 (Claude Code)'");

    expect(await prepare()).toMatchObject({ PIGGERCODE_CLAUDE_PATH: program });
  });

  it('is not missing', async () => {
    await expect((await computer()).prepare()).rejects.toMatchObject(OUTDATED);
  });

  it('is looked for wherever a run without a terminal finds one', async () => {
    const { install, prepare } = await computer();
    const versions = '.local/share/claude/versions';
    await install(`${versions}/2.1.200`, '2.1.200');
    await expect(prepare()).rejects.toMatchObject(OUTDATED);

    const program = await install(`${versions}/2.1.358`, '2.1.358');
    expect(await prepare()).toMatchObject({ PIGGERCODE_CLAUDE_PATH: program });
  });

  it('is the one the computer is set to, and that one is looked at', async () => {
    const { root, install, prepare } = await computer();
    await install('bin/claude', '2.1.299');
    const own = await install('own/claude', '2.1.358');

    expect(await prepare({ PIGGERCODE_CLAUDE_PATH: '~/own/claude' })).toMatchObject({ PIGGERCODE_CLAUDE_PATH: own });
    await expect(prepare({ PIGGERCODE_CLAUDE_PATH: join(root, 'bin/claude') })).rejects.toMatchObject(OUTDATED);
  });

  it('is never one that depends on the folder it is started in', async () => {
    const { root, install, prepare, runs } = await computer();
    const program = await install('bin/claude', '2.1.358');

    // Another program from every folder: this process's, the session's, that of a background run.
    await expect(prepare({ PIGGERCODE_CLAUDE_PATH: relative(process.cwd(), program) })).rejects.toMatchObject(PATH_INVALID);
    await expect(prepare({ PIGGERCODE_CLAUDE_PATH: join(root, 'gone/claude') })).rejects.toMatchObject(PATH_INVALID);
    expect(await runs()).toBe('');
    expect(await prepare({ PATH: relative(process.cwd(), join(root, 'bin')) })).toMatchObject({ PIGGERCODE_CLAUDE_PATH: program });
  });

  it('is the one that is started then, in a terminal and without one', async () => {
    const { root, install, prepare } = await computer();
    const program = await install('bin/claude', '2.1.358');
    const other = await install('other/claude', '2.1.200');
    const account = await prepare();

    for (const session of [{ PATH: join(root, 'other') }, { PATH: join(root, 'bin'), PIGGERCODE_CLAUDE_PATH: other }]) {
      const env = { HOME: root, ...session, ...account };
      expect(requireProviderCliLaunchSpec('claude', { processEnv: env }).command).toBe(program);
      expect(getDefaultClaudeCodePath(env)).toBe(program);
    }
  });

  it('may be any for an account of Anthropic, and is not asked', async () => {
    const { install, prepare, runs } = await computer();
    await install('bin/claude', '2.1.200');

    const env = await prepare({}, 'anthropic');

    expect(env).toEqual({ ANTHROPIC_API_KEY: 'account-key', CLAUDE_CONFIG_DIR: expect.any(String) });
    expect(await runs()).toBe('');
  });
});
