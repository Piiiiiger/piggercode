import { describe, expect, it } from 'vitest';

import type { SessionListIndexItem } from './sessionListIndex';
import {
    applySessionListIndexPresentation,
} from './sessionListIndexPresentation';

function makeHeader(
    title: string,
    partial?: Partial<Extract<SessionListIndexItem, { type: 'header' }>>,
): SessionListIndexItem {
    return {
        type: 'header',
        title,
        ...(partial ?? {}),
    };
}

function makeSession(
    sessionId: string,
    serverId: string,
    serverName: string,
    partial?: Partial<Extract<SessionListIndexItem, { type: 'session' }>>,
): SessionListIndexItem {
    return {
        type: 'session',
        sessionId,
        serverId,
        serverName,
        ...(partial ?? {}),
    };
}

describe('applySessionListIndexPresentation', () => {
    it('groups by server when concurrent grouped presentation is enabled', () => {
        const data: SessionListIndexItem[] = [
            makeHeader('Today', { headerKind: 'date' }),
            makeSession('s1', 'server-a', 'Server A'),
            makeSession('s2', 'server-b', 'Server B'),
            makeSession('s3', 'server-a', 'Server A'),
        ];

        const result = applySessionListIndexPresentation(data, {
            enabled: true,
            presentation: 'grouped',
        });

        expect(result.map((item) => {
            if (item.type === 'header') {
                return `header:${item.headerKind ?? 'date'}:${item.title}`;
            }
            return `session:${item.sessionId}:${item.serverId}`;
        })).toEqual([
            'header:server:Server A',
            'header:date:Today',
            'session:s1:server-a',
            'session:s3:server-a',
            'header:server:Server B',
            'session:s2:server-b',
        ]);
    });
});
