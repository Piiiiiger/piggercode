import { afterEach, describe, expect, it } from 'vitest';
import type { ChildProcess } from 'node:child_process';

import { readProcessInstanceFingerprintSync } from '@piggercode/cli-common/processInstance';
import { isPidAlive, spawnInlineNodeTestProcess, waitForProcessExit } from '@/testkit/process/spawn';

import { retireTerminalClientProcess } from './terminalClientCustody';

let child: ChildProcess | null = null;

function startClient(): { pid: number; processInstanceFingerprint: string } {
  child = spawnInlineNodeTestProcess('setInterval(() => {}, 1000)', { stdio: 'ignore', detached: true });
  const pid = child.pid;
  if (!pid) throw new Error('The test process did not start');
  const processInstanceFingerprint = readProcessInstanceFingerprintSync(pid);
  if (!processInstanceFingerprint) throw new Error('The test process has no OS instance identity');
  return { pid, processInstanceFingerprint };
}

afterEach(async () => {
  if (child?.pid && isPidAlive(child.pid)) {
    child.kill('SIGKILL');
    await waitForProcessExit(child.pid);
  }
  child = null;
});

describe.skipIf(process.platform === 'win32')('the recorded client process of a terminal its user owns', () => {
  it('is ended when the attachment is released', async () => {
    const client = startClient();
    await retireTerminalClientProcess(client);
    await waitForProcessExit(client.pid);
    expect(isPidAlive(client.pid)).toBe(false);
  });

  it('is left alone when its process id belongs to another process by now', async () => {
    const client = startClient();
    await retireTerminalClientProcess({ ...client, processInstanceFingerprint: `${client.processInstanceFingerprint}-earlier` });
    expect(isPidAlive(client.pid)).toBe(true);
  });
});
