import { describe, expect, it } from 'vitest';

import { commandRegistry } from './commandRegistry';
import { resolveHelpPageArgs } from './helpPage';

/** These print help for each of their subcommands themselves; their own tests prove it. */
const COMMANDS_THAT_ANSWER_FOR_THEMSELVES = [
  'agy',
  'attach',
  'bug-report',
  'claude',
  'codex',
  'daemon',
  'herdr',
  'notify',
  'resume',
  'service',
  'session',
  'sessions',
  'setup',
];

const words = (line: string) => line.split(' ');

describe('resolveHelpPageArgs', () => {
  it.each([
    ['self update --help', 'self'],
    ['self-update -h', 'self'],
    ['doctor clean -h', 'doctor'],
    ['doctor repair --yes --help', 'doctor'],
    ['status --help', 'doctor'],
    ['service repair --yes --help', 'doctor'],
    ['daemon service repair --yes --help', 'doctor'],
    ['relay host uninstall --yes --help', 'relay'],
    ['server list --help', 'server'],
    ['auth logout --all --help', 'auth'],
    ['logout --help', 'auth'],
    ['automations run a1 --help', 'automation'],
    ['capabilities --help', 'capabilities'],
    ['tools call --source piggercode --tool t --args-json {} --help', 'tools'],
    ['mcp serve --session s --help', 'mcp'],
    ['bridge serve -h', 'mcp'],
  ])('%s shows a page instead of running', (line, page) => {
    expect(resolveHelpPageArgs(words(line))).toEqual([page, 'help']);
  });

  it.each([
    'self update',
    'relay host stop',
    // What stands behind `--` is no option.
    'tools call --tool t -- --help',
    // Commands with a help text for each subcommand print it themselves.
    'service install --help',
    'daemon stop --help',
    'session create --help',
    'claude --help',
    'constructor --help',
    '--help',
  ])('%s is left to the command', (line) => {
    expect(resolveHelpPageArgs(words(line))).toBeNull();
  });

  it('knows every command, so that a new one cannot run when only its help is wanted', () => {
    const unanswered = Object.keys(commandRegistry)
      .filter((command) => resolveHelpPageArgs([command, 'anything', '--help']) === null);
    expect(unanswered.sort()).toEqual(COMMANDS_THAT_ANSWER_FOR_THEMSELVES);
  });
});
