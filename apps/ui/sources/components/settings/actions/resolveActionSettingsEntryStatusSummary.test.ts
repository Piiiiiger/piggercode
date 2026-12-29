import { describe, expect, it } from 'vitest';

import {
    listActionSettingsEntryStatusParts,
    resolveActionSettingsEntryStatusSummary,
    type ActionSettingsEntryStatusTarget,
} from './resolveActionSettingsEntryStatusSummary';
import { normalizeActionsSettings } from './normalizeActionsSettings';

function target(
    id: ActionSettingsEntryStatusTarget['id'],
    state: ActionSettingsEntryStatusTarget['state'] = 'on',
): ActionSettingsEntryStatusTarget {
    return { id, state };
}

describe('resolveActionSettingsEntryStatusSummary', () => {
    it('counts allowed, ask-first and off targets of one action entry and leaves out unavailable ones', () => {
        const settings = normalizeActionsSettings({
            v: 1,
            actions: {
                'review.start': {
                    enabledPlacements: [],
                    disabledPlacements: [],
                    disabledSurfaces: ['session_agent'],
                    approvalRequiredSurfaces: ['cli'],
                },
            },
        });

        expect(resolveActionSettingsEntryStatusSummary({
            settings,
            actionId: 'review.start',
            targets: [
                target('cli'),
                target('session_agent'),
                target('mcp', 'unavailable'),
            ],
        })).toEqual({
            allowedCount: 0,
            askFirstCount: 1,
            offCount: 1,
        });
    });

    it('lists only the states that occur', () => {
        expect(listActionSettingsEntryStatusParts({
            allowedCount: 1,
            askFirstCount: 0,
            offCount: 1,
        }).map((part) => part.key)).toEqual(['allowedCount', 'offCount']);
    });
});
