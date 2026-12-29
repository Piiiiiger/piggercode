import { describe, expect, it } from 'vitest';

import type { McpServerBindingV1, McpServerCatalogEntryV1, McpServersSettingsV1 } from '@piggercode/protocol';

import { deleteMcpServerCatalogEntryV1, upsertMcpServerWithBindingsV1 } from './mcpServerCrud';

const NOW = 1_700_000_000_000;

function stdioServer(id: string, name: string): McpServerCatalogEntryV1 {
    return {
        id,
        name,
        transport: 'stdio',
        stdio: { command: 'node', args: ['server.js'] },
        env: {},
        createdAt: NOW,
        updatedAt: NOW,
    };
}

function allMachinesBinding(id: string, serverId: string): McpServerBindingV1 {
    return { id, serverId, enabled: true, target: { t: 'allMachines' }, createdAt: NOW, updatedAt: NOW };
}

function settingsWith(
    servers: McpServerCatalogEntryV1[],
    bindings: McpServerBindingV1[] = [],
): McpServersSettingsV1 {
    return { v: 1, strictMode: false, servers, bindings };
}

describe('mcpServerCrud', () => {
    it('deletes the bindings of a deleted server and keeps those of the others', () => {
        const settings = settingsWith(
            [stdioServer('s1', 'one'), stdioServer('s2', 'two')],
            [allMachinesBinding('b1', 's1'), allMachinesBinding('b2', 's2')],
        );

        const next = deleteMcpServerCatalogEntryV1(settings, 's1');

        expect(next.servers.map((server) => server.id)).toEqual(['s2']);
        expect(next.bindings.map((binding) => binding.id)).toEqual(['b2']);
    });

    it('returns the original settings when deleting a missing server', () => {
        const settings = settingsWith([stdioServer('s1', 'one')]);

        expect(deleteMcpServerCatalogEntryV1(settings, 'missing')).toBe(settings);
    });

    it('adds a new server with its bindings', () => {
        const next = upsertMcpServerWithBindingsV1(
            settingsWith([]),
            stdioServer('s1', 'one'),
            [allMachinesBinding('b1', 's1')],
        );

        expect(next.servers.map((server) => server.id)).toEqual(['s1']);
        expect(next.bindings.map((binding) => binding.id)).toEqual(['b1']);
    });

    it('updates a server and replaces its bindings', () => {
        const server = stdioServer('s1', 'one');
        const settings = settingsWith([server], [allMachinesBinding('b1', 's1')]);

        const next = upsertMcpServerWithBindingsV1(settings, { ...server, title: 'One' }, [allMachinesBinding('b2', 's1')]);

        expect(next.servers.map(({ id, title }) => ({ id, title }))).toEqual([{ id: 's1', title: 'One' }]);
        expect(next.bindings.map((binding) => binding.id)).toEqual(['b2']);
    });

    it('rejects a name another server already uses', () => {
        const two = stdioServer('s2', 'two');
        const settings = settingsWith([stdioServer('s1', 'one'), two]);

        expect(() => upsertMcpServerWithBindingsV1(settings, { ...two, name: 'one' }, [])).toThrow(/duplicate server name/i);
    });
});
