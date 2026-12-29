import { describe, expect, it } from 'vitest';

import { isActionSettingsApprovalAction, resolveActionSettingsApprovalSurface } from './actionSettingsTargets';

describe('action settings target approval mapping', () => {
    it.each(['mcp', 'cli', 'session_agent'] as const)('lets an action wait for approval in %s', (targetId) => {
        expect(resolveActionSettingsApprovalSurface('review.start', targetId)).toBe(targetId);
    });

    it('lets the buttons of the app ask first', () => {
        expect(resolveActionSettingsApprovalSurface('session.archive', 'contextual_ui')).toBe('ui_button');
    });

    it('offers no approval for voice, where nothing would ask', () => {
        expect(resolveActionSettingsApprovalSurface('review.start', 'voice_tool')).toBeNull();
        expect(resolveActionSettingsApprovalSurface('memory.search', 'voice_action_block')).toBeNull();
    });

    it('identifies approval request actions as not approval-routeable', () => {
        expect(isActionSettingsApprovalAction('approval.request.create')).toBe(true);
        expect(isActionSettingsApprovalAction('approval.request.decide')).toBe(true);
        expect(isActionSettingsApprovalAction('review.start')).toBe(false);
    });
});
