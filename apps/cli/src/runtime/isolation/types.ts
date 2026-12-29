export type BackendIsolationScope = 'execution_run' | 'ephemeral_task';

export type BackendIsolationRequest = Readonly<{
  backendId: string;
  isolationId: string;
  scope: BackendIsolationScope;
  intent?: string;
  cwd: string;
}>;

export type BackendIsolationBundle = Readonly<{
  env: Record<string, string>;
  /** A folder of the run's own that the agent works in, where the project's folder is not to be it. */
  workingDirectory?: string;
  cleanup?: () => void | Promise<void>;
}>;

