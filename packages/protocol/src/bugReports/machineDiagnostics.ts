import { sanitizeBugReportArtifactPath } from './sanitize.js';

export type BugReportMachineDaemonStateLike = {
  daemonLogPath?: string | null;
  [key: string]: unknown;
};

export type BugReportMachineDaemonLogLike = {
  path?: string | null;
  [key: string]: unknown;
};

export type BugReportMachineRuntimeLike = {
  cwd?: string | null;
  [key: string]: unknown;
};

export type BugReportMachineDiagnosticsLike = {
  daemonState: BugReportMachineDaemonStateLike | null;
  daemonLogs: BugReportMachineDaemonLogLike[];
  runtime: BugReportMachineRuntimeLike;
};

export function sanitizeBugReportDaemonDiagnosticsPayload(input: BugReportMachineDiagnosticsLike): {
  daemonState: Record<string, unknown> | null;
  daemonLogs: Array<Record<string, unknown>>;
  runtime: Record<string, unknown>;
} {
  return {
    daemonState: input.daemonState
      ? {
          ...input.daemonState,
          daemonLogPath: sanitizeBugReportArtifactPath(input.daemonState.daemonLogPath as string | null | undefined),
        }
      : null,
    daemonLogs: input.daemonLogs.map((entry) => ({
      ...entry,
      path: sanitizeBugReportArtifactPath(entry.path as string | null | undefined),
    })),
    runtime: {
      ...input.runtime,
      cwd: sanitizeBugReportArtifactPath(input.runtime.cwd as string | null | undefined),
    },
  };
}
