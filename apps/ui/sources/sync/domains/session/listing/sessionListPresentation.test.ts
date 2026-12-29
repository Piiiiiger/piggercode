import { describe, expect, it } from 'vitest';
import type { SessionListViewItem } from './sessionListViewData';
import { resolveSessionListSourceData } from './sessionListPresentation';

function makeSession(id: string, serverId: string, serverName: string): SessionListViewItem {
    return {
        type: 'session',
        session: {
            id,
            seq: 0,
            createdAt: 0,
            updatedAt: 0,
            active: false,
            activeAt: 0,
            metadata: null,
            metadataVersion: 0,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        },
        serverId,
        serverName,
    };
}

describe('resolveSessionListSourceData', () => {
    it('uses selected server cached rows when multi-server is enabled', () => {
        const activeData: SessionListViewItem[] = [makeSession('active-only', 'server-a', 'Server A')];
        const byServerId: Record<string, SessionListViewItem[] | null> = {
            'server-a': activeData,
            'server-b': [makeSession('server-b-1', 'server-b', 'Server B')],
        };

        const result = resolveSessionListSourceData({
            enabled: true,
            activeServerId: 'server-a',
            activeData,
            byServerId,
            selectedServerIds: ['server-a', 'server-b'],
        });

        expect(result?.map((item) => (item.type === 'session' ? item.session.id : item.type))).toEqual([
            'active-only',
            'server-b-1',
        ]);
    });

    it('keeps the loading state when every selected server cache is still cold', () => {
        const activeData: SessionListViewItem[] = [makeSession('active-only', 'server-a', 'Server A')];

        const result = resolveSessionListSourceData({
            enabled: true,
            activeServerId: 'server-a',
            activeData,
            byServerId: {
                'server-a': activeData,
                'server-b': null,
            },
            selectedServerIds: ['server-b'],
        });

        expect(result).toBeNull();
    });
});
