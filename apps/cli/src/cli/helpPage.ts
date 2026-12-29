/** The commands with one help page for all their subcommands, and the command that prints it. */
const HELP_PAGE_BY_COMMAND: ReadonlyMap<string, string> = new Map([
  ['auth', 'auth'],
  ['automation', 'automation'],
  ['automations', 'automation'],
  ['bridge', 'mcp'],
  ['capabilities', 'capabilities'],
  ['connect', 'connect'],
  ['doctor', 'doctor'],
  ['install', 'install'],
  ['logout', 'auth'],
  ['machine', 'machine'],
  ['mcp', 'mcp'],
  ['plugins', 'plugins'],
  ['profile', 'profiles'],
  ['profiles', 'profiles'],
  ['relay', 'relay'],
  ['self', 'self'],
  ['self-update', 'self'],
  ['server', 'server'],
  ['status', 'doctor'],
  ['statusline', 'statusline'],
  ['tools', 'tools'],
]);

/**
 * `--help` behind a command asks what it does, so nothing may run then, however deep the subcommand. Returns the
 * arguments that print the help page instead; null when nobody asked, or when the command answers for each of its
 * subcommands itself.
 */
export function resolveHelpPageArgs(args: readonly string[]): string[] | null {
  if (!asksForHelp(args)) return null;
  const page = isServiceRepair(args) ? 'doctor' : HELP_PAGE_BY_COMMAND.get(args[0] ?? '');
  return page ? [page, 'help'] : null;
}

/** `piggercode help relay host` is `piggercode relay host --help`. Options say nothing about which command is meant. */
export function resolveHelpCommandArgs(args: readonly string[]): string[] {
  const firstOption = args.findIndex((arg) => arg.startsWith('-'));
  return [...(firstOption === -1 ? args : args.slice(0, firstOption)), '--help'];
}

function asksForHelp(args: readonly string[]): boolean {
  const addsMcpServer = (args[0] === 'mcp' || args[0] === 'bridge') && args[1] === 'servers' && args[2] === 'add';
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') return false;
    // What follows is an argument for the server being added, whatever it says.
    if (addsMcpServer && arg === '--arg') index += 1;
    else if (arg === '--help' || arg === '-h') return true;
  }
  return false;
}

/** The older names of `doctor repair`. */
function isServiceRepair(args: readonly string[]): boolean {
  const [service, subcommand] = args[0] === 'daemon' ? args.slice(1) : args;
  return service === 'service' && subcommand === 'repair';
}
