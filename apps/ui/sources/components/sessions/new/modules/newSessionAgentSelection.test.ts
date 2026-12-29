import { describe, expect, it } from 'vitest';

import {
    isAgentSelectableForNewSession,
    resolveProfileAvailabilityForNewSession,
} from './newSessionAgentSelection';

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

    it('marks multi-cli profiles as available when at least one supported agent remains selectable', () => {
        expect(resolveProfileAvailabilityForNewSession({
            candidateBackendEntries: [
                { target: { kind: 'builtInAgent', agentId: 'claude' }, targetKey: 'agent:claude', builtInAgentId: 'claude', family: 'builtInAgent' },
                { target: { kind: 'builtInAgent', agentId: 'codex' }, targetKey: 'agent:codex', builtInAgentId: 'codex', family: 'builtInAgent' },
            ],
            detectionTimestamp: 1,
            availabilityById: { claude: false, codex: true },
        })).toEqual({ available: true });
    });

    it('marks multi-cli profiles unavailable when none of the supported agents is installed', () => {
        expect(resolveProfileAvailabilityForNewSession({
            candidateBackendEntries: [
                { target: { kind: 'builtInAgent', agentId: 'claude' }, targetKey: 'agent:claude', builtInAgentId: 'claude', family: 'builtInAgent' },
                { target: { kind: 'builtInAgent', agentId: 'codex' }, targetKey: 'agent:codex', builtInAgentId: 'codex', family: 'builtInAgent' },
            ],
            detectionTimestamp: 1,
            availabilityById: { claude: false, codex: false },
        })).toEqual({ available: false, reason: 'cli-not-detected:any' });
    });

});
