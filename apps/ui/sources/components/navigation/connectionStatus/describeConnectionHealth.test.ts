import { describe, expect, it } from 'vitest';

import { describeConnectionHealth } from './describeConnectionHealth';
import type { ConnectionHealthKind } from './connectionHealthTypes';

const line = (kind: ConnectionHealthKind, onlineCount = 2, hasUnknownMachines = false) => (
    describeConnectionHealth({ kind, onlineCount, hasUnknownMachines })
);

describe('describeConnectionHealth', () => {
    it('counts the computers only when it knows all of them', () => {
        expect(line('healthy')).toContain('2');
        expect(line('healthy', 1)).not.toBe(line('healthy'));
        expect(line('healthy', 2, true)).not.toMatch(/\d/);
    });

    it('never says connected when something is wrong, and says each thing in its own words', () => {
        const kinds: ConnectionHealthKind[] = [
            'server_unreachable', 'server_error', 'auth_required', 'no_machine', 'machine_offline', 'machine_not_ready', 'connecting',
        ];
        const lines = kinds.map((kind) => line(kind));
        expect(new Set(lines).size).toBe(kinds.length);
        for (const text of lines) expect(text).not.toMatch(/^Connected/);
    });
});
