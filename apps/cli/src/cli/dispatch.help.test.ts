import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

const defaultHandlerSpy = vi.fn(async () => {});

vi.mock('@/backends/catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/backends/catalog')>();
  return {
    ...actual,
    requireCatalogEntry: vi.fn(() => ({
      getCliCommandHandler: async () => defaultHandlerSpy,
    })),
  };
});

import packageJson from '../../package.json';
import { dispatchCli } from './dispatch';

describe('dispatchCli root help', () => {
  let output = captureConsoleText();

  beforeEach(() => {
    process.exitCode = undefined;
    defaultHandlerSpy.mockClear();
    output.restore();
    output = captureConsoleText();
  });

  afterEach(() => {
    process.exitCode = undefined;
    output.restore();
  });

  it('prints vendor-agnostic root help without invoking the default backend handler', async () => {
    await dispatchCli({
      args: ['--help'],
      rawArgv: ['happier', '--help'],
      terminalRuntime: null,
    });

    expect(defaultHandlerSpy).not.toHaveBeenCalled();
    // The brand banner, like every other titled page.
    expect(output.lines.join('\n').replace(/\u001b\[[0-9;]*m/gu, '')).toMatch(/^PiggerCode\nRun, watch and steer your coding agents from any device\.$/mu);
    expect(output.lines).toContainEqual(expect.stringContaining('piggercode codex'));
    expect(output.lines).toContainEqual(expect.stringContaining('piggercode session'));
    expect(output.lines).toContainEqual(expect.stringContaining('piggercode resume [<session-id-or-prefix>]'));
    expect(output.lines.join('\n')).not.toMatch(/^\s*happier sessions(?:\s|$)/m);
    expect(output.lines).not.toContainEqual(expect.stringContaining('Claude Code Options'));
  });

  it('routes capabilities JSON requests without invoking the default backend handler', async () => {
    await dispatchCli({
      args: ['capabilities', '--json'],
      rawArgv: ['happier', 'capabilities', '--json'],
      terminalRuntime: null,
    });

    expect(defaultHandlerSpy).not.toHaveBeenCalled();
    expect(output.lines).toContainEqual(expect.stringContaining('"kind":"capabilities_describe"'));
  });

  it('routes the hidden plural sessions compatibility alias without invoking the default backend handler', async () => {
    await dispatchCli({
      args: ['sessions', '--help'],
      rawArgv: ['happier', 'sessions', '--help'],
      terminalRuntime: null,
    });

    expect(defaultHandlerSpy).not.toHaveBeenCalled();
  });

  const run = async (line: string) => {
    const args = line.split(' ');
    await dispatchCli({ args, rawArgv: ['piggercode', ...args], terminalRuntime: null });
    return output.lines.join('\n').replace(/\u001b\[[0-9;]*m/gu, '');
  };

  it.each([
    ['server list --help', 'piggercode server - '],
    ['capabilities --help', 'piggercode capabilities - '],
    ['mcp servers unbind --binding-id b --help', 'piggercode mcp servers unbind'],
    ['tools call --source piggercode --tool t --args-json {} --session-id s --help', 'piggercode tools - '],
  ])('%s explains the command and does not run it', async (line, page) => {
    expect(await run(line)).toContain(page);
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    'auth', 'automation', 'capabilities', 'connect', 'doctor', 'install', 'machine', 'mcp', 'plugins', 'profiles',
    'relay', 'self', 'server', 'statusline', 'tools',
  ])('%s has a help page', async (command) => {
    expect(await run(`${command} help`)).toMatch(new RegExp(`^(?:Usage: )?piggercode ${command}\\b`, 'mu'));
    expect(process.exitCode).toBeUndefined();
  });

  it('answers the words "help" and "version" like the flags', async () => {
    expect(await run('help')).toContain('Run, watch and steer your coding agents');
    expect(await run('help server')).toContain('piggercode server - ');
    expect(await run('help plugins list --json --')).toContain('piggercode plugins');
    expect((await run('version')).split('\n').at(-1)).toBe(packageJson.version);
    expect(defaultHandlerSpy).not.toHaveBeenCalled();
  });

  it('returns the predecessor empty plugin catalog without starting the default agent', async () => {
    await dispatchCli({
      args: ['plugins', 'list', '--json'],
      rawArgv: ['happier', 'plugins', 'list', '--json'],
      terminalRuntime: null,
    });

    expect(defaultHandlerSpy).not.toHaveBeenCalled();
    expect(output.lines).toContainEqual(JSON.stringify({
      v: 1,
      ok: true,
      kind: 'plugins_list',
      data: { plugins: [] },
    }));
  });
});
