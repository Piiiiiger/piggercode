import { describe, expect, it } from 'vitest';

import { createPendingDomain } from './pending';

function createHarness(initial: any = {}) {
    let setCalls = 0;
    let state: any = {
        sessions: {},
        sessionPending: {},
        sessionMessages: {},
        ...initial,
    };

    const get = () => state;
    const set = (updater: any) => {
        setCalls += 1;
        const next = typeof updater === 'function' ? updater(state) : updater;
        if (next === state) return;
        state = { ...state, ...next };
    };

    const domain = createPendingDomain({ get, set } as any);
    return { get, getSetCalls: () => setCalls, domain };
}

describe('pending domain: ordering', () => {
    it('applies pending and discarded refresh projections in one state transition', () => {
        const { get, getSetCalls, domain } = createHarness();
        const pendingMessage = {
            id: 'p1',
            localId: 'p1',
            createdAt: 2_000,
            updatedAt: 2_000,
            text: 'pending',
            rawRecord: { role: 'user', content: { type: 'text', text: 'pending' } } as any,
        };
        const discardedMessage = {
            id: 'd1',
            localId: 'd1',
            createdAt: 3_000,
            updatedAt: 3_000,
            text: 'discarded',
            rawRecord: { role: 'user', content: { type: 'text', text: 'discarded' } } as any,
            discardedAt: 3_100,
            discardedReason: 'manual' as const,
        };

        domain.applyPendingSnapshot('s1', {
            messages: [pendingMessage],
            discarded: [discardedMessage],
        });

        expect(getSetCalls()).toBe(1);
        expect(get().sessionPending.s1).toEqual({
            messages: [pendingMessage],
            discarded: [discardedMessage],
            isLoaded: true,
        });
    });

    it('preserves state references for equivalent upserts and absent removals', () => {
        const { get, domain } = createHarness();
        const pendingMessage = {
            id: 'p1',
            localId: 'p1',
            createdAt: 2_000,
            updatedAt: 2_000,
            text: 'pending',
            rawRecord: { role: 'user', content: { type: 'text', text: 'pending' } } as any,
        };

        domain.upsertPendingMessage('s1', pendingMessage);
        const stateBeforeEquivalentUpsert = get();
        const bucketBeforeEquivalentUpsert = stateBeforeEquivalentUpsert.sessionPending.s1;

        domain.upsertPendingMessage('s1', { ...pendingMessage });

        expect(get()).toBe(stateBeforeEquivalentUpsert);
        expect(get().sessionPending.s1).toBe(bucketBeforeEquivalentUpsert);

        const stateBeforeAbsentRemoval = get();
        domain.removePendingMessage('s1', 'missing-pending-id');

        expect(get()).toBe(stateBeforeAbsentRemoval);
    });

    it('keeps newly queued pending messages in arrival order even when timestamps regress', () => {
        const { get, domain } = createHarness();

        domain.upsertPendingMessage('s1', {
            id: 'p1',
            localId: 'p1',
            createdAt: 2_000,
            updatedAt: 2_000,
            text: 'first',
            rawRecord: { role: 'user', content: { type: 'text', text: 'first' } } as any,
        });

        domain.upsertPendingMessage('s1', {
            id: 'p2',
            localId: 'p2',
            createdAt: 1_000,
            updatedAt: 1_000,
            text: 'second',
            rawRecord: { role: 'user', content: { type: 'text', text: 'second' } } as any,
        });

        expect(get().sessionPending.s1.messages.map((message: any) => message.id)).toEqual(['p1', 'p2']);
    });

});
