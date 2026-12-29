import { describe, it, expect } from 'vitest';

import { CLAUDE_CORE } from './core';

describe('CLAUDE_CORE', () => {
    it('keeps core identity and resume contracts stable', () => {
        expect(CLAUDE_CORE.id).toBe('claude');
        expect(CLAUDE_CORE.flavorAliases).toEqual(['claude']);
        expect(CLAUDE_CORE.resume.vendorResumeIdField).toBe('claudeSessionId');
        expect(CLAUDE_CORE.uiConnectedService).toEqual({
            serviceId: 'anthropic',
            label: 'Claude Code',
            connectRoute: '/settings/connect/claude',
        });
    });
});
