import { describe, expect, it } from 'vitest';

import { MachineMetadataSchema } from './storageTypes';

describe('MachineMetadataSchema', () => {
    it('preserves the daemon typed session-attach capability when advertised', () => {
        const parsed = MachineMetadataSchema.parse({
            host: 'host',
            platform: 'darwin',
            happyCliVersion: '0.2.10',
            happyHomeDir: '/tmp/happier',
            homeDir: '/tmp',
            daemonTerminalSessionAttachSupported: true,
        });

        expect(parsed.daemonTerminalSessionAttachSupported).toBe(true);
    });

    it('preserves the daemon session-goal capability when advertised', () => {
        const parsed = MachineMetadataSchema.parse({
            host: 'host',
            platform: 'darwin',
            happyCliVersion: '0.2.10',
            happyHomeDir: '/tmp/happier',
            homeDir: '/tmp',
            daemonSessionGoalControlsSupported: true,
        });

        expect(parsed.daemonSessionGoalControlsSupported).toBe(true);
    });
});
