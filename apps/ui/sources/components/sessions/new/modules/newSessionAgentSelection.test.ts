import { describe, expect, it } from 'vitest';

import { isAgentSelectableForNewSession } from './newSessionAgentSelection';

describe('newSessionAgentSelection', () => {
    it('treats all agents as selectable before detection completes', () => {
        expect(isAgentSelectableForNewSession({
            agentId: 'codex',
            detectionTimestamp: 0,
            availabilityById: { codex: false },
        })).toBe(true);
    });

    it('treats missing availability as unavailable after detection completes', () => {
        expect(isAgentSelectableForNewSession({
            agentId: 'codex',
            detectionTimestamp: 1,
            availabilityById: {},
        })).toBe(false);
    });
});
