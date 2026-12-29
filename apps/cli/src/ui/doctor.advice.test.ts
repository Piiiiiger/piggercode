import { afterEach, describe, expect, it, vi } from 'vitest';

import { captureConsoleText } from '@/testkit/logger/captureOutput';

const {
  runningDaemon,
  buildDoctorSnapshotMock,
  checkIfDaemonRunningAndCleanupStaleStateMock,
  findAllHappyProcessesMock,
  readCredentialsMock,
  readDaemonStateMock,
  readSettingsMock,
} = vi.hoisted(() => ({
  runningDaemon: { startedWithCliVersion: '0.0.0-other', startedWithPublicReleaseChannel: 'preview' },
  buildDoctorSnapshotMock: vi.fn(async () => ({
    capturedAt: '2026-04-09T00:00:00.000Z',
    server: {
      activeServerId: 'cloud',
      serverUrl: 'https://relay.example.test',
      publicServerUrl: 'https://relay.example.test',
      webappUrl: 'https://app.example.test',
    },
    accountId: 'acct_123',
    settings: {
      activeServerId: 'cloud',
      servers: [
        {
          id: 'cloud',
          name: 'Happier Cloud',
          serverUrl: 'https://relay.example.test',
          publicServerUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
          createdAt: 0,
          updatedAt: 0,
          lastUsedAt: 0,
        },
      ],
      knownAccountIds: ['acct_123'],
    },
    relays: {
      happier: {
        relays: [
          {
            id: 'dev:user',
            ring: 'dev',
            scope: 'user',
            installed: true,
            version: '0.2.5-dev.7.1',
            relayUrl: 'http://127.0.0.1:4400',
            healthy: true,
            serviceActive: true,
            serviceEnabled: true,
          },
        ],
      },
    },
    daemonStatus: {
      server: {
        activeServerId: 'cloud',
        serverUrl: 'https://relay.example.test',
        localServerUrl: null,
        publicServerUrl: 'https://relay.example.test',
        webappUrl: 'https://app.example.test',
        comparableKey: 'https://relay.example.test',
      },
      daemon: {
        running: true,
        pid: 4321,
        httpPort: 7777,
        ...runningDaemon,
        runtimeId: 'runtime-123',
        startupSource: 'background-service',
        serviceManaged: true,
        serviceLabel: 'com.piggercode.cli.daemon.default',
      },
      service: {
        installed: true,
        running: true,
      },
      auth: {
        authenticated: true,
        machineRegistered: true,
        machineId: 'machine_123',
        needsAuth: false,
        accountId: 'acct_123',
      },
    },
  })),
  checkIfDaemonRunningAndCleanupStaleStateMock: vi.fn(async () => true),
  findAllHappyProcessesMock: vi.fn(async () => [
    { pid: 4320, type: 'current', command: 'piggercode doctor' },
    { pid: 4321, type: 'daemon', command: 'piggercode daemon start-sync' },
    { pid: 4322, type: 'daemon-spawned-session', command: 'piggercode claude --started-by daemon' },
  ]),
  readCredentialsMock: vi.fn(async () => ({ token: 'header.payload.sig' })),
  readDaemonStateMock: vi.fn(async () => ({
    pid: 4321,
    httpPort: 7777,
    startedAt: Date.now(),
    startedWithCliVersion: '0.0.0-other',
    startedWithPublicReleaseChannel: 'preview',
    startupSource: 'background-service',
    serviceManaged: true,
    serviceLabel: 'com.piggercode.cli.daemon.default',
    runtimeId: 'runtime-123',
  })),
  readSettingsMock: vi.fn(async () => ({
    schemaVersion: 5,
    onboardingCompleted: true,
    activeServerId: 'cloud',
    servers: {
      cloud: {
        id: 'cloud',
        name: 'Happier Cloud',
        serverUrl: 'https://relay.example.test',
        publicServerUrl: 'https://relay.example.test',
        webappUrl: 'https://app.example.test',
        createdAt: 0,
        updatedAt: 0,
        lastUsedAt: 0,
      },
    },
  })),
}));

vi.mock('@/configuration', () => ({
  configuration: {
    activeServerId: 'cloud',
    serverUrl: 'https://relay.example.test',
    publicServerUrl: 'https://relay.example.test',
    webappUrl: 'https://app.example.test',
    publicReleaseRing: 'stable',
    happyHomeDir: '/tmp/user/.piggercode',
    logsDir: '/tmp/user/.piggercode/logs',
    daemonStateFile: '/tmp/user/.piggercode/daemon.state.json',
    currentCliVersion: '9.9.9',
  },
}));

vi.mock('@/persistence', () => ({
  readCredentials: () => readCredentialsMock(),
  readDaemonState: () => readDaemonStateMock(),
  readSettings: () => readSettingsMock(),
}));

vi.mock('@/daemon/controlClient', () => ({
  checkIfDaemonRunningAndCleanupStaleState: () => checkIfDaemonRunningAndCleanupStaleStateMock(),
}));

vi.mock('@/daemon/doctor', () => ({
  findAllHappyProcesses: () => findAllHappyProcessesMock(),
}));

vi.mock('@/ui/doctorSnapshot', () => ({
  buildDoctorSnapshot: () => buildDoctorSnapshotMock(),
}));

import packageJson from '../../package.json';
import { runDoctorCommand } from './doctor';

describe('what the diagnosis advises', () => {
  afterEach(() => {
    buildDoctorSnapshotMock.mockClear();
    checkIfDaemonRunningAndCleanupStaleStateMock.mockClear();
    findAllHappyProcessesMock.mockClear();
    readCredentialsMock.mockClear();
    readDaemonStateMock.mockClear();
    readSettingsMock.mockClear();
    vi.restoreAllMocks();
  });

  const diagnose = async (): Promise<string> => {
    const output = captureConsoleText();
    try {
      await runDoctorCommand('all');
      return output.text();
    } finally {
      output.restore();
    }
  };

  it('names the way to switch when the running service is another version than this one', async () => {
    const text = await diagnose();

    expect(text).toContain('Current CLI differs from the running daemon');
    expect(text.split('piggercode doctor repair')).toHaveLength(2);
    expect(text).toContain('Configured relay profiles:');
    expect(text).toContain('Local relay installs:');
    expect(text).toContain('http://127.0.0.1:4400');
    expect(text).toContain('Current status:');
    expect(readDaemonStateMock).not.toHaveBeenCalled();
    expect(checkIfDaemonRunningAndCleanupStaleStateMock).not.toHaveBeenCalled();
  });

  it('lists the processes of a healthy installation without advising to end or repair anything', async () => {
    Object.assign(runningDaemon, { startedWithCliVersion: packageJson.version, startedWithPublicReleaseChannel: 'stable' });
    const text = await diagnose();

    expect(text).toContain('PID 4321');
    expect(text).toContain('PID 4322');
    expect(text).not.toMatch(/doctor (?:clean|repair)|runaway|clean up/iu);
  });
});
