export function showRelayHelp(): void {
  // Keep help output concise; detailed relay profile management remains under `piggercode server ...` for now.
  console.log('piggercode relay inspect-target [--json]');
  console.log('piggercode relay use <relay-url | --local [--local-channel stable|preview|dev]> [--json] [--server-url <url>] [--webapp-url <url>] [--local-server-url <url>] [--name <name>]');
  console.log('piggercode relay add <relay-url | --local [--local-channel stable|preview|dev]> [--json] [--server-url <url>] [--webapp-url <url>] [--local-server-url <url>] [--name <name>]');
  console.log('piggercode relay set <relay-url | --local [--local-channel stable|preview|dev]> [--use] [--json] [--server-url <url>] [--webapp-url <url>] [--local-server-url <url>] [--name <name>]');
  console.log('piggercode relay host <install|status|start|stop|restart|uninstall> [--ssh <user@host>] [--mode user|system] [--channel stable|preview|dev] [--env KEY=VALUE]... [--server-binary <path>] [--lan | --expose | --host <ip>] [--use] [--yes] [--json]');
  console.log('  --lan           Bind to a LAN/Tailscale IP (auto-detected; prompts if multiple interfaces found)');
  console.log('  --expose        Bind to all interfaces (0.0.0.0)');
  console.log('  --host <ip>     Bind to a specific IP address');
  console.log('  --use           Use this relay from this computer, also when it uses another one so far');
  console.log('piggercode relay start-daemon [--local-channel stable|preview|dev]   # activate local relay profile + start the daemon');
  console.log('piggercode relay auth [--local-channel stable|preview|dev] [auth flags]  # activate local relay profile + `auth login` against it');
  console.log('');
  console.log('--local picks the local relay matching the current CLI channel; if none exists, the command errors and lists other channels.');
  console.log('--local-channel forces an explicit channel.');
  console.log('');
  console.log('A local `relay host install` asks which address other devices should reach the relay at, and stores it in the');
  console.log('relay profile. Without a terminal, or with --yes, it keeps an already-reachable bind address, otherwise takes the');
  console.log('first reachable one, and prints what it chose. Installing again updates the relay; a computer that uses another');
  console.log('relay or address keeps it unless you add --use.');
}
