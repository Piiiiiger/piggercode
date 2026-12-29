import { normalizePublicReleaseRingId, type PublicReleaseRingId } from '@piggercode/release-runtime/releaseRings';

type RelayRuntimeMode = 'user' | 'system';

type RelayRuntimePlatform = NodeJS.Platform;

export type RelayRuntimeDefaults = Readonly<{
  channel: PublicReleaseRingId;
  mode: RelayRuntimeMode;
  installRoot: string;
  binDir: string;
  configDir: string;
  dataDir: string;
  logDir: string;
  serviceName: string;
  serverHost: string;
  serverPort: number;
  healthPath: string;
}>;

type RelayRuntimeHealthResult = Readonly<{
  reachable: boolean;
  portOpen: boolean;
  pingOk: boolean;
  url: string;
  statusCode: number | null;
  version: string | null;
}>;

function resolveChannelSuffix(channel: PublicReleaseRingId): string {
  if (channel === 'stable') return '';
  if (channel === 'preview') return 'preview';
  return 'dev';
}

function appendChannelSuffix(base: string, channel: PublicReleaseRingId): string {
  const suffix = resolveChannelSuffix(channel);
  return suffix ? `${base}-${suffix}` : base;
}

function normalizeMode(raw: unknown): RelayRuntimeMode {
  return String(raw ?? '').trim().toLowerCase() === 'system' ? 'system' : 'user';
}

function normalizeChannel(raw: unknown): PublicReleaseRingId {
  const normalized = normalizePublicReleaseRingId(String(raw ?? '').trim());
  return normalized === 'stable' || normalized === 'preview' || normalized === 'publicdev'
    ? normalized
    : 'stable';
}

function buildRelayRuntimeUrl(params: Readonly<{
  host: string;
  port: number;
  path: string;
}>): string {
  const path = String(params.path ?? '').trim() || '/v1/version';
  return `http://${params.host}:${params.port}${path.startsWith('/') ? path : `/${path}`}`;
}

export function resolveRelayRuntimeDefaults(params: Readonly<{
  platform?: RelayRuntimePlatform;
  mode?: RelayRuntimeMode;
  channel?: PublicReleaseRingId;
  homeDir?: string;
}> = {}): RelayRuntimeDefaults {
  const platform = (String(params.platform ?? process.platform).trim() || process.platform) as RelayRuntimePlatform;
  const mode = normalizeMode(params.mode);
  const channel = normalizeChannel(params.channel);
  const homeDir = String(params.homeDir ?? '').trim();

  if (mode === 'system') {
    return {
      channel,
      mode,
      installRoot: appendChannelSuffix('/opt/happier', channel),
      binDir: '/usr/local/bin',
      configDir: appendChannelSuffix('/etc/happier', channel),
      dataDir: appendChannelSuffix('/var/lib/happier', channel),
      logDir: appendChannelSuffix('/var/log/happier', channel),
      serviceName: appendChannelSuffix('happier-server', channel),
      serverHost: '127.0.0.1',
      serverPort: 3005,
      healthPath: '/v1/version',
    };
  }

  const happierHome = platform === 'win32'
    ? `${homeDir || 'C:\\Users\\Default'}\\.piggercode`
    : `${homeDir || '/tmp'}/.piggercode`;
  const installRoot = appendChannelSuffix(
    platform === 'win32' ? `${happierHome}\\self-host` : `${happierHome}/self-host`,
    channel,
  );

  return {
    channel,
    mode,
    installRoot,
    binDir: platform === 'win32' ? `${happierHome}\\bin` : `${happierHome}/bin`,
    configDir: platform === 'win32' ? `${installRoot}\\config` : `${installRoot}/config`,
    dataDir: platform === 'win32' ? `${installRoot}\\data` : `${installRoot}/data`,
    logDir: platform === 'win32' ? `${installRoot}\\logs` : `${installRoot}/logs`,
    serviceName: appendChannelSuffix('happier-server', channel),
    serverHost: '127.0.0.1',
    serverPort: 3005,
    healthPath: '/v1/version',
  };
}

export async function checkRelayRuntimeHealth(params: Readonly<{
  host: string;
  port: number;
  path?: string;
  timeoutMs: number;
  probePortOpen: (params: Readonly<{ host: string; port: number; timeoutMs: number }>) => Promise<boolean>;
  fetchJson: (params: Readonly<{ url: string; timeoutMs: number }>) => Promise<Readonly<{
    ok: boolean;
    status: number;
    body: unknown;
  }>>;
}>): Promise<RelayRuntimeHealthResult> {
  const host = String(params.host ?? '').trim() || '127.0.0.1';
  const port = Number.isFinite(params.port) ? Math.floor(params.port) : 3005;
  const timeoutMs = Number.isFinite(params.timeoutMs) ? Math.max(1, Math.floor(params.timeoutMs)) : 30_000;
  const url = buildRelayRuntimeUrl({ host, port, path: params.path ?? '/v1/version' });

  const sleep = async (ms: number): Promise<void> => {
    if (ms <= 0) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });
  };

  const start = Date.now();
  const retryDelayMs = 250;
  let last: RelayRuntimeHealthResult = {
    reachable: false,
    portOpen: false,
    pingOk: false,
    url,
    statusCode: null,
    version: null,
  };

  while (true) {
    const elapsed = Date.now() - start;
    const remaining = timeoutMs - elapsed;
    if (remaining <= 0) return last;

    const attemptTimeoutMs = Math.max(1, Math.min(1_000, remaining));
    let portOpen = false;
    try {
      portOpen = await params.probePortOpen({ host, port, timeoutMs: attemptTimeoutMs });
    } catch {
      portOpen = false;
    }

    if (!portOpen) {
      last = {
        reachable: false,
        portOpen: false,
        pingOk: false,
        url,
        statusCode: null,
        version: null,
      };
      await sleep(Math.min(retryDelayMs, remaining));
      continue;
    }

    let response: Readonly<{ ok: boolean; status: number; body: unknown }> | null = null;
    try {
      response = await params.fetchJson({ url, timeoutMs: attemptTimeoutMs });
    } catch {
      response = null;
    }

    const body = response?.body;
    const version = body && typeof body === 'object' && typeof (body as { version?: unknown }).version === 'string'
      ? String((body as { version: string }).version)
      : null;
    const pingOk = response?.ok === true;
    last = {
      reachable: portOpen && pingOk,
      portOpen,
      pingOk,
      url,
      statusCode: typeof response?.status === 'number' ? response.status : null,
      version,
    };
    if (last.reachable) return last;

    await sleep(Math.min(retryDelayMs, remaining));
  }
}
