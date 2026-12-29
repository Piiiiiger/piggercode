import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { encodeMachineStoredContent } from '@/api/machine/machineStoredContent';
import { resolvePublishedMachineContent } from '@/api/machine/resolveMachineRegistrationContent';
import type { Credentials } from '@/persistence';
import packageJson from '../../../../package.json';
import { readManagementMachines } from './readManagementMachines';

// The relay's HTTP API is the boundary: the machine inventory and the account's encryption mode.
vi.mock('axios');

const credentials = { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(5) } } satisfies Credentials;

function machineMetadata(metadata: Readonly<Record<string, unknown>>): string {
  // Machines without a published data key store their metadata under the account's own key.
  return encodeMachineStoredContent(resolvePublishedMachineContent(credentials, undefined, 'e2ee').context, metadata);
}

function serveRelay(machines: unknown): void {
  vi.mocked(axios.get).mockImplementation(async (url: string) => {
    if (url.endsWith('/v1/machines')) {
      if (machines instanceof Error) throw machines;
      return { status: 200, data: machines };
    }
    if (url.endsWith('/v1/account/encryption')) return { status: 404, data: null };
    throw new Error(`unexpected request ${url}`);
  });
}

afterEach(() => {
  vi.mocked(axios.get).mockReset();
});

describe('readManagementMachines', () => {
  it('lists every live machine whose CLI predates single-machine management, unreadable ones included', async () => {
    serveRelay([
      { id: 'vm', metadata: machineMetadata({ host: 'vm', happyCliVersion: '0.3.42' }) },
      { id: 'mac', metadata: machineMetadata({ host: 'old-mac', happyCliVersion: '0.3.41' }) },
      { id: 'unreadable', metadata: 'not-machine-content' },
      { id: 'asleep', metadata: machineMetadata({ host: 'asleep', happyCliVersion: 'unknown' }) },
      { id: 'retired', revokedAt: 5, metadata: machineMetadata({ host: 'retired', happyCliVersion: '0.1.0' }) },
      { id: 'replaced', replacedByMachineId: 'vm', metadata: machineMetadata({ host: 'replaced', happyCliVersion: '0.1.0' }) },
    ]);

    await expect(readManagementMachines({ credentials, machineId: 'vm' })).resolves.toEqual({
      // A version that cannot be read or ordered could belong to any CLI: it blocks launches like an old one.
      outdatedMachines: ['old-mac', 'unreadable', 'asleep'],
      thisMachineInUse: true,
    });
  });

  it('does not count a computer that runs the CLI from this source as outdated', async () => {
    serveRelay([{ id: 'vm', metadata: machineMetadata({ host: 'vm', happyCliVersion: packageJson.version }) }]);

    await expect(readManagementMachines({ credentials, machineId: 'vm' })).resolves.toEqual({
      outdatedMachines: [],
      thisMachineInUse: true,
    });
  });

  it('tells a machine in use from one that was removed, replaced or never registered', async () => {
    const metadata = machineMetadata({ host: 'vm', happyCliVersion: '0.3.42' });
    serveRelay([
      { id: 'in-use', metadata },
      { id: 'removed', revokedAt: 5, metadata },
      { id: 'replaced', replacedByMachineId: 'in-use', metadata },
    ]);
    const isInUse = async (machineId: string) => (await readManagementMachines({ credentials, machineId })).thisMachineInUse;

    await expect(isInUse('in-use')).resolves.toBe(true);
    await expect(isInUse('removed')).resolves.toBe(false);
    await expect(isInUse('replaced')).resolves.toBe(false);
    await expect(isInUse('never-registered')).resolves.toBe(false);
  });

  it('keeps launches refused when the list cannot be read', async () => {
    serveRelay(new Error('relay unreachable'));

    await expect(readManagementMachines({ credentials, machineId: 'vm' })).resolves.toEqual({
      outdatedMachines: ['(the machine list could not be read)'],
      thisMachineInUse: false,
    });
  });
});
