import { open } from 'node:fs/promises';

import { readDaemonState } from '@/persistence';
import { listDaemonLogFiles } from '@/ui/logger';
import { redactBugReportSensitiveText } from '@piggercode/protocol';
import { buildDoctorSnapshot, type DoctorSnapshot } from '@/ui/doctorSnapshot';
import { DIAGNOSTIC_RECENT_DAEMON_LOG_COUNT } from '@/utils/logs/logRetention';

export type BugReportMachineDiagnosticsSnapshot = {
  daemonState: {
    pid: number;
    httpPort: number;
    startedAt: number;
    startedWithCliVersion: string;
    hasControlToken: boolean;
    daemonLogPath: string | null;
  } | null;
  daemonLogs: Array<{ file: string; path: string; modifiedAt: string }>;
  doctorSnapshot: DoctorSnapshot | null;
  runtime: {
    cwd: string;
    platform: string;
    nodeVersion: string;
  };
};

type CollectMachineDiagnosticsOptions = {
  daemonLogLimit?: number;
};

function trimTextTailToMaxBytes(input: string, maxBytes: number): string {
  const normalized = Math.max(1_024, Math.floor(maxBytes));
  const encoder = new TextEncoder();
  if (encoder.encode(input).byteLength <= normalized) return input;

  let low = 0;
  let high = input.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = input.slice(mid);
    if (encoder.encode(candidate).byteLength > normalized) {
      low = mid + 1;
      continue;
    }
    high = mid;
  }
  return input.slice(low);
}

export async function readBugReportLogTail(path: string, maxBytes: number): Promise<string> {
  const normalizedMax = Math.max(1_024, Math.floor(maxBytes));
  const file = await open(path, 'r');
  try {
    const metadata = await file.stat();
    const start = Math.max(0, metadata.size - normalizedMax);
    const size = Math.max(0, metadata.size - start);
    if (size <= 0) return '';
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await file.read(buffer, 0, size, start);
    const tail = buffer.subarray(0, bytesRead).toString('utf8');
    const redacted = redactBugReportSensitiveText(tail);
    return trimTextTailToMaxBytes(redacted, normalizedMax);
  } finally {
    await file.close();
  }
}

export async function collectBugReportMachineDiagnosticsSnapshot(
  options: CollectMachineDiagnosticsOptions = {},
): Promise<BugReportMachineDiagnosticsSnapshot> {
  const daemonLogLimit = Number.isFinite(options.daemonLogLimit) ? Math.max(1, Math.floor(options.daemonLogLimit!)) : DIAGNOSTIC_RECENT_DAEMON_LOG_COUNT;

  const daemonState = await readDaemonState();
  const daemonLogs = await listDaemonLogFiles(daemonLogLimit);

  let doctorSnapshot: DoctorSnapshot | null = null;
  try {
    doctorSnapshot = await buildDoctorSnapshot();
  } catch {
    doctorSnapshot = null;
  }

  return {
    daemonState: daemonState
      ? {
          pid: daemonState.pid,
          httpPort: daemonState.httpPort,
          startedAt: daemonState.startedAt,
          startedWithCliVersion: daemonState.startedWithCliVersion,
          hasControlToken: Boolean(daemonState.controlToken),
          daemonLogPath: daemonState.daemonLogPath ?? null,
        }
      : null,
    daemonLogs: daemonLogs.map((entry) => ({
      file: entry.file,
      path: entry.path,
      modifiedAt: entry.modified.toISOString(),
    })),
    doctorSnapshot,
    runtime: {
      cwd: process.cwd(),
      platform: process.platform,
      nodeVersion: process.version,
    },
  };
}
