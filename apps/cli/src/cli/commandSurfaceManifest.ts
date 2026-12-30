export type CliCommandSurfaceEntry = Readonly<{
  command: string | null;
  rootHelpLabel: string;
  rootHelpDescription: string;
  rootHelpDetail?: string;
}>;

export const RESUME_COMMAND_USAGE = 'piggercode resume [<session-id-or-prefix>]';

const ROOT_HELP_COMMANDS: readonly CliCommandSurfaceEntry[] = [
  {
    command: null,
    rootHelpLabel: 'piggercode [options]',
    rootHelpDescription: 'Start a Claude session here and in the app',
  },
  {
    command: 'setup',
    rootHelpLabel: 'piggercode setup',
    rootHelpDescription: 'Connect this computer to your PiggerCode account',
    rootHelpDetail: 'choose where your relay lives, then sign in',
  },
  {
    command: 'auth',
    rootHelpLabel: 'piggercode auth',
    rootHelpDescription: 'Manage authentication',
  },
  {
    command: 'mcp',
    rootHelpLabel: 'piggercode mcp',
    rootHelpDescription: 'Serve the PiggerCode tools to other programs over MCP',
  },
  {
    command: 'codex',
    rootHelpLabel: 'piggercode codex',
    rootHelpDescription: 'Start a Codex session; "piggercode agy" starts an Antigravity one',
  },
  {
    command: 'connect',
    rootHelpLabel: 'piggercode connect',
    rootHelpDescription: 'Connect AI vendor API keys',
  },
  {
    command: 'notify',
    rootHelpLabel: 'piggercode notify',
    rootHelpDescription: 'Send push notification',
  },
  {
    command: 'install',
    rootHelpLabel: 'piggercode install',
    rootHelpDescription: 'Install provider CLIs and helpers',
  },
  {
    command: 'status',
    rootHelpLabel: 'piggercode status',
    rootHelpDescription: 'Show system status and recommended repairs',
  },
  {
    command: 'statusline',
    rootHelpLabel: 'piggercode statusline',
    rootHelpDescription: 'Configure and render the status panel for Claude Code, Codex, and Antigravity CLI',
  },
  {
    command: 'service',
    rootHelpLabel: 'piggercode service',
    rootHelpDescription: 'Manage automatic startup',
    rootHelpDetail: 'background services on this computer',
  },
  {
    command: 'daemon',
    rootHelpLabel: 'piggercode daemon',
    rootHelpDescription: 'Manage the local daemon process',
    rootHelpDetail: 'started manually or via automatic startup',
  },
  {
    command: 'relay',
    rootHelpLabel: 'piggercode relay',
    rootHelpDescription: 'Choose a relay, or run one on this computer',
    rootHelpDetail: 'install or update it with piggercode relay host install',
  },
  {
    command: 'doctor',
    rootHelpLabel: 'piggercode doctor',
    rootHelpDescription: 'System diagnostics & troubleshooting',
  },
  {
    command: 'self',
    rootHelpLabel: 'piggercode self update',
    rootHelpDescription: 'Update PiggerCode on this computer',
  },
  {
    command: 'herdr',
    rootHelpLabel: 'piggercode herdr',
    rootHelpDescription: 'Open Herdr for local terminal sessions',
  },
  {
    command: 'attach',
    rootHelpLabel: 'piggercode attach <session-id>',
    rootHelpDescription: 'Attach a terminal to a running session',
  },
  {
    command: 'session',
    rootHelpLabel: 'piggercode session',
    rootHelpDescription: 'Manage sessions and execution runs',
    rootHelpDetail: 'create scripted sessions with piggercode session create --help',
  },
  {
    command: 'resume',
    rootHelpLabel: RESUME_COMMAND_USAGE,
    rootHelpDescription: 'Join a running session, or reopen a stopped one',
  },
];

export function listRootHelpCommands(): readonly CliCommandSurfaceEntry[] {
  return ROOT_HELP_COMMANDS;
}
