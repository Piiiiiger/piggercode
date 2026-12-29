import type { Automation, AutomationRun } from '@/sync/domains/automations/automationTypes';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';

import type { StoreGet, StoreSet } from './_shared';

const AUTOMATION_RUNS_RETENTION_MAX_PER_AUTOMATION = loadSyncTuning().automationRunsRetentionMaxPerAutomation;

export type AutomationsDomain = {
    automations: Record<string, Automation>;
    automationRunsByAutomationId: Record<string, AutomationRun[]>;
    applyAutomations: (automations: Automation[]) => void;
    setAutomationRuns: (automationId: string, runs: AutomationRun[]) => void;
};

function sortRunsNewestFirst(runs: AutomationRun[]): AutomationRun[] {
    return runs
        .slice()
        .sort((left, right) => {
            if (right.scheduledAt !== left.scheduledAt) {
                return right.scheduledAt - left.scheduledAt;
            }
            return right.updatedAt - left.updatedAt;
        })
        .slice(0, AUTOMATION_RUNS_RETENTION_MAX_PER_AUTOMATION);
}

export function createAutomationsDomain<S extends AutomationsDomain>({
    set,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
}): AutomationsDomain {
    return {
        automations: {},
        automationRunsByAutomationId: {},
        applyAutomations: (automations) =>
            set((state) => {
                const next: Record<string, Automation> = {};
                for (const automation of automations) {
                    next[automation.id] = automation;
                }
                return {
                    ...state,
                    automations: next,
                };
            }),
        setAutomationRuns: (automationId, runs) =>
            set((state) => ({
                ...state,
                automationRunsByAutomationId: {
                    ...state.automationRunsByAutomationId,
                    [automationId]: sortRunsNewestFirst(runs),
                },
            })),
    };
}
