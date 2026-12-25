export type CliCommandSurfaceEntry = Readonly<{
  command: string | null;
  rootHelpLabel?: string;
  rootHelpDescription?: string;
  rootHelpDetail?: string;
}>;

export const RESUME_COMMAND_USAGE = 'piggercode resume [<session-id-or-prefix>]';

const COMMAND_SURFACE_MANIFEST: readonly CliCommandSurfaceEntry[] = [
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
    command: 'automation',
    rootHelpLabel: 'piggercode automation',
    rootHelpDescription: 'Trigger and manage automations',
  },
  {
    command: 'mcp',
    rootHelpLabel: 'piggercode mcp',
    rootHelpDescription: 'Expose the MCP server and manage MCP clients',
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
    command: 'doctor',
    rootHelpLabel: 'piggercode doctor',
    rootHelpDescription: 'System diagnostics & troubleshooting',
  },
  {
    command: 'herdr',
    rootHelpLabel: 'piggercode herdr',
    rootHelpDescription: 'Open Herdr for local terminal sessions',
  },
  {
    command: 'uninstall',
  },
  {
    command: 'logout',
  },
  {
    command: 'attach',
    rootHelpLabel: 'piggercode attach <session-id>',
    rootHelpDescription: 'Attach a terminal to a running session',
  },
  {
    command: 'self',
  },
  {
    command: 'server',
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
  {
    // Compatibility alias: intentionally accepted but omitted from root help.
    command: 'sessions',
  },
  {
    // Compatibility alias: intentionally accepted but omitted from root help.
    command: 'automations',
  },
];

export function listRootHelpCommands(): readonly CliCommandSurfaceEntry[] {
  return COMMAND_SURFACE_MANIFEST.filter((entry) => typeof entry.rootHelpLabel === 'string');
}
