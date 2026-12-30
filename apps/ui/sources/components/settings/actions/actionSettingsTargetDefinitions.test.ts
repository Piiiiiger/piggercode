import { getActionSpec, listActionSpecs, type ActionId } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import { listActionSettingsTargetDefinitions } from './actionSettingsTargetDefinitions';

const targetsOf = (actionId: ActionId) => listActionSettingsTargetDefinitions(getActionSpec(actionId)).map((target) => target.id);

describe('action settings target definitions', () => {
    it('offers the places in the app only for the two actions whose buttons obey them', () => {
        const actionsWithButton = listActionSpecs().map((spec) => spec.id).filter((id) => targetsOf(id).includes('contextual_ui'));
        expect(actionsWithButton.sort()).toEqual(['session.archive', 'session.unarchive']);
    });

    it('offers the command line, sessions and MCP clients wherever an action can be used from there', () => {
        for (const spec of listActionSpecs()) {
            const targets = targetsOf(spec.id);
            for (const surface of ['cli', 'mcp', 'session_agent'] as const) {
                expect(targets.includes(surface), `${spec.id} in ${surface}`).toBe(spec.surfaces[surface] === true);
            }
        }
    });
});
