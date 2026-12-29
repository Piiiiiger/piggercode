import { randomUUID } from 'node:crypto';

import { SystemTaskSpecSchema } from '@piggercode/protocol';
import { createLiveRemoteSshBootstrapTaskKind } from './ssh/liveRemoteSshBootstrap';
import { CLI_UPDATE_SYSTEM_TASK_KIND, createCliUpdateRemoteTaskKind } from './kinds/cliUpdateRemote';
import { readCliUpdateFactsForThisCli } from '@/cli/runtime/update/cliUpdateFacts';
import { configuration } from '@/configuration';
import { projectPath } from '@/projectPath';
import { createSystemTasksRunner } from './systemTasksRunner';

type SystemTasksRunnerAdapter = Readonly<{
  start: (params: Record<string, unknown>) => Promise<unknown>;
  poll: (params: Record<string, unknown>) => Promise<unknown>;
  respond: (params: Record<string, unknown>) => Promise<void>;
}>;

let liveRunnerAdapter: SystemTasksRunnerAdapter | null = null;

export function getLiveSystemTasksRunnerAdapter(): SystemTasksRunnerAdapter {
  if (liveRunnerAdapter) {
    return liveRunnerAdapter;
  }

  const runner = createSystemTasksRunner({
    kinds: {
      'remote.ssh.bootstrapMachine.v1': createLiveRemoteSshBootstrapTaskKind(),
      [CLI_UPDATE_SYSTEM_TASK_KIND]: createCliUpdateRemoteTaskKind({
        readFacts: readCliUpdateFactsForThisCli,
        publicReleaseRing: configuration.publicReleaseRing,
        script: process.argv[1] ?? process.execPath,
        cwd: projectPath(),
        logsDir: configuration.logsDir,
      }),
    },
  });

  liveRunnerAdapter = {
    start: async (params) => {
      const spec = SystemTaskSpecSchema.parse(params.spec ?? null);
      return await runner.start({
        taskId: `system-task:${randomUUID()}`,
        kind: spec.kind,
        params: spec.params,
      });
    },
    poll: async (params) => {
      return await runner.poll({
        taskId: String(params.taskId ?? '').trim(),
        cursor: typeof params.cursor === 'number' ? params.cursor : Number(params.cursor ?? 0),
      });
    },
    respond: async (params) => {
      await runner.respond({
        taskId: String(params.taskId ?? '').trim(),
        answer: params.answer,
      });
    },
  };

  return liveRunnerAdapter;
}
