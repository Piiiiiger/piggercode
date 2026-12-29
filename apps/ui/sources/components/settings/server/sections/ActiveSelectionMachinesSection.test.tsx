import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import type { Machine } from '@/sync/domains/state/storageTypes';

import { installServerSettingsHooksCommonModuleMocks } from '../hooks/serverSettingsHooksTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installServerSettingsHooksCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key, params) => (params ? `${key}(${JSON.stringify(params)})` : key),
        });
    },
});

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children, ...props }: any) => React.createElement('ItemGroup', props, children),
}));
vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: any) => React.createElement('Item', props),
}));
vi.mock('@/components/sessions/new/components/MachineCliGlyphs', () => ({ MachineCliGlyphs: () => null }));

function machine(id: string, host: string | undefined): Machine {
    return {
        id, seq: 0, active: false, activeAt: 0, createdAt: 0, updatedAt: 0,
        metadata: host === undefined ? null : { host } as Machine['metadata'],
        metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
    } as Machine;
}

describe('ActiveSelectionMachinesSection', () => {
    it('counts the machines of each relay and names an unnamed one in the app\'s language', async () => {
        const { ActiveSelectionMachinesSection } = await import('./ActiveSelectionMachinesSection');
        const { tree } = await renderScreen(React.createElement(ActiveSelectionMachinesSection, {
            hasAnyVisibleMachines: true,
            showMachinesGroupedByServer: true,
            visibleMachineGroups: [
                { serverId: 'a', serverName: 'Relay A', status: 'idle', machines: [machine('m1', 'mac'), machine('m2', undefined)] },
                { serverId: 'b', serverName: 'Relay B', status: 'signedOut', machines: [] },
            ],
            allMachines: [],
            activeServerId: 'a',
            machinesTitle: 'Machines',
            themeColors: { textSecondary: '#666', status: { connected: '#0f0', disconnected: '#f00' } },
            onOpenMachine: vi.fn(),
        } as React.ComponentProps<typeof ActiveSelectionMachinesSection>));

        expect(tree.findAllByType('ItemGroup' as any).map((group) => group.props.footer)).toEqual([
            'settings.machineCount({"count":2})',
            'settings.machineCount({"count":0}) • server.signedOut',
        ]);
        expect(tree.findAllByType('Item' as any).map((item) => item.props.title)).toEqual([
            'mac', 'status.unknown', 'newSession.noMachinesFound',
        ]);
    });
});
