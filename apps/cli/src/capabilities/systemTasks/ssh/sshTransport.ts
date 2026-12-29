export type SshAuth =
  | Readonly<{ mode: 'agent' }>
  | Readonly<{ mode: 'keyFile'; privateKeyPath: string }>
  | Readonly<{ mode: 'passwordPrompt' }>
  | Readonly<{ mode: 'password'; password: string }>;

export function safeBashSingleQuote(value: string): string {
  const raw = String(value ?? '');
  if (raw === '') return "''";
  return `'${raw.replaceAll("'", `'\"'\"'`)}'`;
}

export function parseJsonLinesBestEffort<T>(stdout: string): T | null {
  const lines = String(stdout ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    try {
      return JSON.parse(line) as T;
    } catch {
      // continue
    }
  }

  return null;
}

function buildSshTransportArgs(params: Readonly<{
  knownHostsPath?: string;
  sshConfigFile?: string;
  knownHostsMode?: 'app' | 'system';
  auth: SshAuth;
  port?: number;
  connectTimeoutSec: number;
  serverAliveIntervalSec: number;
  serverAliveCountMax: number;
  portFlag: '-p' | '-P';
}>): string[] {
  const args: string[] = [];
  if (params.sshConfigFile) {
    args.unshift('-F', params.sshConfigFile);
  }
  args.push(
    '-o', `BatchMode=${params.auth.mode === 'password' ? 'no' : 'yes'}`,
    '-o', 'StrictHostKeyChecking=yes',
  );

  if ((params.knownHostsMode ?? 'app') === 'app') {
    args.push(
      '-o', `UserKnownHostsFile=${params.knownHostsPath ?? ''}`,
      '-o', 'GlobalKnownHostsFile=/dev/null',
    );
  }

  args.push(
    '-o', `ConnectTimeout=${params.connectTimeoutSec}`,
    '-o', `ServerAliveInterval=${params.serverAliveIntervalSec}`,
    '-o', `ServerAliveCountMax=${params.serverAliveCountMax}`,
    '-o', 'LogLevel=ERROR',
  );

  if (params.auth.mode === 'keyFile') {
    args.push('-i', params.auth.privateKeyPath);
  }
  if (params.auth.mode === 'password') {
    args.push('-o', 'NumberOfPasswordPrompts=1');
    args.push('-o', 'PreferredAuthentications=password,keyboard-interactive');
  }
  if (typeof params.port === 'number' && Number.isFinite(params.port) && params.port > 0) {
    args.push(params.portFlag, String(Math.floor(params.port)));
  }

  return args;
}

export function buildSshCommand(params: Readonly<{
  sshBin: string;
  target: string;
  remoteCommand: readonly string[];
  sshConfigFile?: string;
  knownHostsPath?: string;
  knownHostsMode?: 'app' | 'system';
  auth: SshAuth;
  port?: number;
  connectTimeoutSec: number;
  serverAliveIntervalSec: number;
  serverAliveCountMax: number;
}>): Readonly<{
  command: string;
  args: string[];
  redactedLabel: string;
}> {
  const args = buildSshTransportArgs({
    knownHostsPath: params.knownHostsPath,
    sshConfigFile: params.sshConfigFile,
    knownHostsMode: params.knownHostsMode,
    auth: params.auth,
    port: params.port,
    connectTimeoutSec: params.connectTimeoutSec,
    serverAliveIntervalSec: params.serverAliveIntervalSec,
    serverAliveCountMax: params.serverAliveCountMax,
    portFlag: '-p',
  });

  args.push(params.target, ...params.remoteCommand);

  const commandLabel = params.remoteCommand.length >= 2
    ? `${params.remoteCommand[0]} ${params.remoteCommand[1]} …`
    : `${params.remoteCommand[0] ?? 'remote'} …`;

  return {
    command: params.sshBin,
    args,
    redactedLabel: `${params.sshBin} ${params.target} ${commandLabel}`,
  };
}

export function buildScpCommand(params: Readonly<{
  scpBin: string;
  target: string;
  localPath: string;
  remotePath: string;
  sshConfigFile?: string;
  knownHostsPath?: string;
  knownHostsMode?: 'app' | 'system';
  auth: SshAuth;
  port?: number;
  connectTimeoutSec: number;
  serverAliveIntervalSec: number;
  serverAliveCountMax: number;
}>): Readonly<{
  command: string;
  args: string[];
  redactedLabel: string;
}> {
  const args = buildSshTransportArgs({
    knownHostsPath: params.knownHostsPath,
    sshConfigFile: params.sshConfigFile,
    knownHostsMode: params.knownHostsMode,
    auth: params.auth,
    port: params.port,
    connectTimeoutSec: params.connectTimeoutSec,
    serverAliveIntervalSec: params.serverAliveIntervalSec,
    serverAliveCountMax: params.serverAliveCountMax,
    portFlag: '-P',
  });

  args.push('-r', params.localPath, `${params.target}:${params.remotePath}`);

  return {
    command: params.scpBin,
    args,
    redactedLabel: `${params.scpBin} ${params.localPath} ${params.target}:…`,
  };
}
