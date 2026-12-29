import { describe, expect, it } from 'vitest';

import { loadSyncTuning } from '@/sync/runtime/syncTuning';

import { createAutomationsDomain } from './automations';

type Automation = {
    id: string;
    name: string;
    enabled: boolean;
    updatedAt: number;
};

type AutomationRun = {
    id: string;
    automationId: string;
    state: 'queued' | 'running' | 'succeeded' | 'failed';
    scheduledAt: number;
    updatedAt: number;
};

type State = ReturnType<typeof createAutomationsDomain>;

function createHarness(): {
    state: State;
    get: () => State;
    set: (updater: (state: State) => State) => void;
} {
    let state = {} as State;
    const get = () => state;
    const set = (updater: (draft: State) => State) => {
        state = updater(state);
    };
    state = createAutomationsDomain({ get, set } as any);
    return { state, get, set };
}

function automation(input: Partial<Automation> & Pick<Automation, 'id'>): Automation {
    return {
        id: input.id,
        name: input.name ?? input.id,
        enabled: input.enabled ?? true,
        updatedAt: input.updatedAt ?? 1,
    };
}

function run(input: Partial<AutomationRun> & Pick<AutomationRun, 'id' | 'automationId'>): AutomationRun {
    return {
        id: input.id,
        automationId: input.automationId,
        state: input.state ?? 'queued',
        scheduledAt: input.scheduledAt ?? 1,
        updatedAt: input.updatedAt ?? 1,
    };
}

describe('createAutomationsDomain', () => {
    it('initializes with empty automation state', () => {
        const harness = createHarness();
        expect(harness.get().automations).toEqual({});
        expect(harness.get().automationRunsByAutomationId).toEqual({});
    });

    it('replaces automations map when applying a snapshot', () => {
        const harness = createHarness();
        harness.get().applyAutomations([automation({ id: 'a1' }), automation({ id: 'a2' })] as any);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a1', 'a2']);

        harness.get().applyAutomations([automation({ id: 'a3' })] as any);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a3']);
    });

    it('retains only the newest configured runs per automation', () => {
        const cap = (loadSyncTuning() as { automationRunsRetentionMaxPerAutomation?: number }).automationRunsRetentionMaxPerAutomation ?? 200;
        const harness = createHarness();

        harness.get().setAutomationRuns(
            'a1',
            Array.from({ length: cap + 2 }, (_, index) =>
                run({ id: `r${index + 1}`, automationId: 'a1', scheduledAt: index + 1 }),
            ) as any,
        );

        expect(harness.get().automationRunsByAutomationId.a1).toHaveLength(cap);
        expect(harness.get().automationRunsByAutomationId.a1?.[0]?.id).toBe(`r${cap + 2}`);
        expect(harness.get().automationRunsByAutomationId.a1?.at(-1)?.id).toBe('r3');
    });

});
