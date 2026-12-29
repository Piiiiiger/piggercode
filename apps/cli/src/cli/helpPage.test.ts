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
    ['mcp servers unbind --binding-id b --help', 'mcp'],
    ['mcp servers unbind --binding-id b --arg --help', 'mcp'],
    ['bridge servers unbind --binding-id b -h', 'mcp'],
    ['mcp servers add --name n --arg x --help', 'mcp'],
    ['mcp servers add --name n --arg --arg --help', 'mcp'],
  ])('%s shows a page instead of running', (line, page) => {
    expect(resolveHelpPageArgs(words(line))).toEqual([page, 'help']);
  });

  it.each([
    'self update',
    'relay host stop',
    // The value of --arg is an argument of the MCP server being added, and so is everything behind `--`.
    'mcp servers add --name n --arg --help',
    'mcp servers add --name n -- --help',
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
