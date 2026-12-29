import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installAgentInputAssetLoader, installAgentInputCommonModuleMocks } from './agentInputTestHelpers';

installAgentInputCommonModuleMocks({
    storage: async (importOriginal) => await importOriginal(),
});
beforeEach(installAgentInputAssetLoader);

type AgentInputProps = React.ComponentProps<typeof import('./AgentInput').AgentInput>;

const connectionStatus: AgentInputProps['connectionStatus'] = { text: 'online', color: 'green', dotColor: 'green' };

async function renderComposer(overrides: Partial<AgentInputProps>) {
    const { AgentInput } = await import('./AgentInput');
    return renderScreen(<AgentInput
        value=""
        placeholder="Message"
        onChangeText={() => {}}
        onSend={() => {}}
        autocompleteKinds={[]}
        autocompleteSuggestions={async () => []}
        agentType="claude"
        {...overrides}
    />);
}

describe('AgentInput status row', () => {
    it('shows the actions of its host even without another status item', async () => {
        const screen = await renderComposer({
            statusTrailingActions: React.createElement('View', { testID: 'host-status-action' }),
        });

        expect(screen.findByTestId('agent-input-status-trailing')).toBeTruthy();
        expect(screen.findByTestId('host-status-action')).toBeTruthy();
    });

    it('leaves out the permission mode where the host shows it in an editable chip', async () => {
        const labels = async (showStatusPermissionMode: boolean) => {
            const screen = await renderComposer({ connectionStatus, permissionMode: 'acceptEdits', showStatusPermissionMode });
            return screen.getTextContent();
        };

        const mode = (await labels(true)).replace(await labels(false), '');
        expect(mode).not.toBe('');
        expect(await labels(false)).not.toContain(mode);
    });

    it('hands a status badge its press', async () => {
        const onPress = vi.fn();
        const screen = await renderComposer({
            connectionStatus,
            statusBadges: [{
                key: 'work-state',
                label: 'Goal: migrate plugin support',
                testID: 'work-state-badge',
                accessibilityLabel: 'Session work state',
                onPress,
            }],
        });

        act(() => screen.findByTestId('work-state-badge')?.props.onPress?.({}));

        expect(onPress).toHaveBeenCalledTimes(1);
    });

    it('opens the popover of a status badge by a press and closes it again', async () => {
        const screen = await renderComposer({
            connectionStatus,
            statusBadges: [{
                key: 'work-state',
                label: 'Goal: migrate plugin support',
                testID: 'work-state-badge',
                accessibilityLabel: 'Session work state',
                renderPopover: ({ open, onRequestClose }) => open
                    ? React.createElement('WorkStatePopover', { testID: 'work-state-popover', onRequestClose })
                    : null,
            }],
        });
        expect(screen.findByTestId('work-state-popover')).toBeNull();

        act(() => screen.findByTestId('work-state-badge')?.props.onPress?.({}));
        const popover = screen.findByTestId('work-state-popover');
        expect(popover).toBeTruthy();

        act(() => popover?.props.onRequestClose());
        expect(screen.findByTestId('work-state-popover')).toBeNull();
    });
});
