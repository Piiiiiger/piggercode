import { describe, expect, it } from 'vitest';

import { DEFAULT_ACTIONS_SETTINGS_V1 } from '@piggercode/protocol';

import { setActionEnabled, setActionTargetApprovalRequired, setActionTargetSelected } from './actionSettingsTargets';
import { applyActionSettingsTargetControlState, resolveActionSettingsTargetControlState } from './resolveActionSettingsControlState';

describe('actionSettingsTargets', () => {
    it.each(['session.archive', 'session.unarchive'] as const)('configures confirmation for %s UI buttons', (actionId) => {
        const askFirst = applyActionSettingsTargetControlState({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId,
            targetId: 'contextual_ui',
            value: 'ask_first',
        });
        expect(resolveActionSettingsTargetControlState({ settings: askFirst, actionId, targetId: 'contextual_ui' }))
            .toMatchObject({ kind: 'approval', value: 'ask_first', approvalSurface: 'ui_button' });
        const allowed = applyActionSettingsTargetControlState({
            settings: askFirst, actionId, targetId: 'contextual_ui', value: 'allowed',
        });
        expect(resolveActionSettingsTargetControlState({ settings: allowed, actionId, targetId: 'contextual_ui' }))
            .toMatchObject({ kind: 'approval', value: 'allowed', approvalSurface: 'ui_button' });
    });
    it('stores approval required surfaces through approvalRequiredSurfaces', () => {
        const next = setActionTargetApprovalRequired({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'review.start',
            targetId: 'mcp',
            approvalRequired: true,
        });

        expect(next.actions['review.start']).toEqual({
            enabledPlacements: [],
            disabledSurfaces: [],
            disabledPlacements: [],
            approvalRequiredSurfaces: ['mcp'],
        });
    });

    it('keeps stored choices this page does not show', () => {
        const stored = {
            enabledPlacements: ['agent_input_chips' as const],
            disabledSurfaces: [],
            disabledPlacements: ['command_palette' as const],
            approvalRequiredSurfaces: ['ui_slash_command' as const, 'voice_tool' as const],
        };
        const off = applyActionSettingsTargetControlState({
            settings: {
                ...DEFAULT_ACTIONS_SETTINGS_V1,
                actions: { ...DEFAULT_ACTIONS_SETTINGS_V1.actions, 'review.start': { ...stored, toolExposureModes: {} } },
            },
            actionId: 'review.start',
            targetId: 'voice_tool',
            value: 'off',
        });
        expect(off.actions['review.start']).toEqual({ ...stored, disabledSurfaces: ['voice_tool'] });
        const on = applyActionSettingsTargetControlState({
            settings: off, actionId: 'review.start', targetId: 'voice_tool', value: 'on',
        });
        expect(on.actions['review.start']).toEqual(stored);
    });

    it('disables integration surfaces through disabledSurfaces', () => {
        const next = setActionTargetSelected({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'review.start',
            targetId: 'mcp',
            selected: false,
        });

        expect(next.actions['review.start']).toEqual({
            enabledPlacements: [],
            disabledSurfaces: ['mcp'],
            disabledPlacements: [],
            approvalRequiredSurfaces: [],
        });
    });

    it('disables the session agent surface through disabledSurfaces', () => {
        const next = setActionTargetSelected({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'session.message.send',
            targetId: 'session_agent',
            selected: false,
        });

        expect(next.actions['session.message.send']).toEqual({
            enabledPlacements: [],
            disabledSurfaces: ['session_agent'],
            disabledPlacements: [],
            approvalRequiredSurfaces: [],
        });
    });

    it('stores global action disablement separately from target overrides', () => {
        const next = setActionEnabled({
            settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId: 'review.start',
            enabled: false,
        });

        expect(next.actions['review.start']).toEqual({
            enabled: false,
            enabledPlacements: [],
            disabledSurfaces: [],
            disabledPlacements: [],
            approvalRequiredSurfaces: [],
        });
    });
});
