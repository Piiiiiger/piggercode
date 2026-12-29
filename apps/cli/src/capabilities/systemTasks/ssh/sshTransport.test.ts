import { describe, expect, it } from 'vitest';

import {
  buildSshCommand,
} from './sshTransport';

describe('buildSshCommand', () => {
  it('builds strict ssh invocations with an isolated known_hosts file and selected identity', () => {
    expect(buildSshCommand({
      sshBin: 'ssh',
      target: 'dev@example.test',
      remoteCommand: ['bash', '-lc', 'echo ok'],
      sshConfigFile: '/tmp/lima-ssh.config',
      knownHostsPath: '/tmp/happier-known-hosts',
      auth: { mode: 'agent' },
      connectTimeoutSec: 15,
      serverAliveIntervalSec: 20,
      serverAliveCountMax: 2,
    })).toEqual({
      command: 'ssh',
      args: [
        '-F', '/tmp/lima-ssh.config',
        '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=yes',
        '-o', 'UserKnownHostsFile=/tmp/happier-known-hosts',
        '-o', 'GlobalKnownHostsFile=/dev/null',
        '-o', 'ConnectTimeout=15',
        '-o', 'ServerAliveInterval=20',
        '-o', 'ServerAliveCountMax=2',
        '-o', 'LogLevel=ERROR',
        'dev@example.test',
        'bash',
        '-lc',
        'echo ok',
      ],
      redactedLabel: 'ssh dev@example.test bash -lc …',
    });

    expect(buildSshCommand({
      sshBin: 'ssh',
      target: 'dev@example.test',
      remoteCommand: ['uname', '-s'],
      sshConfigFile: '/tmp/lima-ssh.config',
      knownHostsPath: '/tmp/happier-known-hosts',
      auth: { mode: 'keyFile', privateKeyPath: '/Users/alex/.ssh/id_ed25519' },
      connectTimeoutSec: 15,
      serverAliveIntervalSec: 20,
      serverAliveCountMax: 2,
    }).args).toContain('/Users/alex/.ssh/id_ed25519');
  });
});
