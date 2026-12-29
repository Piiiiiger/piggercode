import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { powershell } = vi.hoisted(() => ({ powershell: vi.fn<() => string>() }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: powershell,
}));

import { resolveActiveCliPayloadVersionIds } from './resolveActiveCliPayloadVersionIds';

const home = '/tmp/piggercode-win32-versions';
const self = { ProcessId: process.pid, Name: 'piggercode.exe', CommandLine: '"C:\\piggercode.exe" self' };
const session = (version: string) => ({
  ProcessId: 4_194_304,
  Name: 'piggercode.exe',
  CommandLine: `"${home}/.piggercode/cli/versions/${version}/piggercode.exe" claude --started-by daemon`,
});

describe('resolveActiveCliPayloadVersionIds on Windows', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  beforeEach(() => { Object.defineProperty(process, 'platform', { ...platform, value: 'win32' }); });
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
    powershell.mockReset();
  });

  const inUse = (): Promise<string[]> => resolveActiveCliPayloadVersionIds({
    channel: 'stable',
    homeDir: home,
    processEnv: { PIGGERCODE_HOME_DIR: `${home}/.piggercode` },
    orderedVersionIdsNewestFirst: ['0.3.62', '0.3.61', '0.3.60'],
    platform: 'win32',
  });

  it('names the version that a session runs', async () => {
    powershell.mockReturnValue(JSON.stringify([self, session('0.3.60'), { ProcessId: 4, Name: 'System', CommandLine: null }]));
    await expect(inUse()).resolves.toEqual(['0.3.60']);
  });

  it.each([
    ['nothing at all', () => { throw new Error('powershell.exe is not allowed here'); }],
    ['no command line of a program that can be a session', () => JSON.stringify([self, { ...session('0.3.60'), CommandLine: null }])],
  ])('gives no answer when Windows tells %s', async (_case, answer) => {
    powershell.mockImplementation(answer);
    await expect(inUse()).rejects.toThrow('could not list the running programs');
  });
});
