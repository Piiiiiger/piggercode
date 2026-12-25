import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';

export function buildTrackedSpawnOptions(params: Readonly<{
  options: SpawnSessionOptions;
  environmentVariables?: SpawnSessionOptions['environmentVariables'];
  materializationDiagnostics?: SpawnSessionOptions['materializationDiagnostics'];
  actualTerminal?: SpawnSessionOptions['terminal'];
}>): SpawnSessionOptions {
  const {
    existingSessionAttachPayload: _existingSessionAttachPayload,
    initialTranscriptAfterSeq: _initialTranscriptAfterSeq,
    executionAuthorization: _executionAuthorization,
    ...trackedOptions
  } = params.options;
  return {
    ...trackedOptions,
    // Persist the place the window really opened in, not the one that was asked for.
    ...(params.actualTerminal ? { terminal: params.actualTerminal } : {}),
    ...(params.environmentVariables ? { environmentVariables: params.environmentVariables } : {}),
    ...(params.materializationDiagnostics ? { materializationDiagnostics: params.materializationDiagnostics } : {}),
  };
}

export type DaemonSpawnRuntimeSelection = Readonly<{
  /** A preflight query about Codex's ACP server, which has its own command. A session start never asks for it. */
  experimentalCodexAcp?: boolean;
  directory?: string;
  environmentVariables?: NodeJS.ProcessEnv;
  /** Preflight queries may observe prerequisites without installing or updating them. */
  readinessOnly?: boolean;
  /** What a session that does not exist yet asks its agent for; absent when an existing one is opened again. */
  newSession?: Readonly<Pick<SpawnSessionOptions, 'modelId'> & {
    configOptionOverrides?: SpawnSessionOptions['sessionConfigOptionOverrides'];
  }>;
}>;

export type DaemonSpawnValidationResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; errorMessage: string; reasonCode?: string }>;

export type DaemonSpawnHooks = Readonly<{
  validateSpawn?: (params: DaemonSpawnRuntimeSelection) => Promise<DaemonSpawnValidationResult>;
  buildExtraEnvForChild?: () => Record<string, string>;
}>;
