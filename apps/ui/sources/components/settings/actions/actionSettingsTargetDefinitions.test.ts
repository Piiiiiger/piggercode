import { buildLocalVoiceAgentSystemPrompt } from '@piggercode/agents';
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

    it('offers a voice switch exactly where turning it off changes what a voice conversation is told', () => {
        const complete = buildLocalVoiceAgentSystemPrompt();
        for (const spec of listActionSpecs()) {
            const matters = buildLocalVoiceAgentSystemPrompt({ disabledActionIds: [spec.id] }) !== complete;
            expect(targetsOf(spec.id).includes('voice_tool'), spec.id).toBe(matters);
        }
        expect(targetsOf('action.spec.get')).toContain('voice_tool');
        expect(targetsOf('action.spec.search')).not.toContain('voice_tool');
    });

    it('offers the voice action block only for the two actions that searching past conversations needs', () => {
        const actions = listActionSpecs().map((spec) => spec.id).filter((id) => targetsOf(id).includes('voice_action_block'));
        expect(actions.sort()).toEqual(['memory.get_window', 'memory.search']);
    });
});
