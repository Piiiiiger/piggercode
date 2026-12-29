import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import type { SelectionListOption } from '@/components/ui/selectionList';
import { t } from '@/text';

const state = vi.hoisted(() => ({
    connectedServicesV2: [] as unknown[],
    agyAccounts: [] as unknown[],
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

// What the relay and the chosen computer answer.
vi.mock('@/sync/store/hooks', () => ({
    useProfile: () => ({ connectedServicesV2: state.connectedServicesV2 }),
}));
vi.mock('@/hooks/server/connectedServices/useConnectedServiceQuotaBadges', () => ({
    useConnectedServiceQuotaBadges: () => ({}),
}));
vi.mock('@/hooks/server/connectedServices/useMachineAgyAccounts', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/hooks/server/connectedServices/useMachineAgyAccounts')>(),
    useMachineAgyAccounts: (_machineId: string | null, enabled: boolean) => (enabled ? state.agyAccounts : []),
}));

const AUTOMATIC = t('sessionInfo.accountAuto');

describe('useNewSessionAccountAssignmentChip', () => {
    const push = vi.fn();

    beforeEach(() => {
        push.mockReset();
        state.connectedServicesV2 = [];
        state.agyAccounts = [];
    });

    async function openPage(agentId: string) {
        const { useNewSessionAccountAssignmentChip } = await import('./useNewSessionAccountAssignmentChip');
        const hook = await renderHook(() => {
            const [agentOptionState, setAgentOptionState] = React.useState<Record<string, unknown> | null>(null);
            return useNewSessionAccountAssignmentChip({
                agentId,
                targetMachineId: 'machine-1',
                agentOptionState,
                settings: { connectedServicesProfileLabelByKey: {} },
                router: { push },
                setAgentOptionStateForCurrentAgent: (key, value) => setAgentOptionState((previous) => ({ ...previous, [key]: value })),
            });
        });
        const popover = () => {
            const content = hook.getCurrent().accountAssignmentChip?.collapsedContentPopover;
            if (!content || typeof content.renderContent !== 'function') throw new Error('The page offers no accounts');
            return { label: content.label, renderContent: content.renderContent };
        };
        const options = () => {
            const list = popover().renderContent({ requestClose: vi.fn(), maxHeight: 420 }) as React.ReactElement<{
                rootStep: { sections: readonly [{ options: readonly SelectionListOption[] }] };
            }>;
            return list.props.rootStep.sections[0].options;
        };
        return {
            hook,
            label: () => popover().label,
            options,
            choose: async (label: string) => {
                await act(async () => { options().find((option) => option.label === label)?.onSelect?.(); });
            },
        };
    }

    const claudeAccounts = [{
        serviceId: 'claude-subscription',
        profiles: [{ profileId: 'work', status: 'connected', kind: 'oauth', providerEmail: 'work@example.com' }],
    }, {
        serviceId: 'anthropic',
        profiles: [{ profileId: 'key', status: 'connected', kind: 'token' }],
    }];

    it('says that no account is connected and leads to where one is added', async () => {
        const page = await openPage('claude');
        expect(page.label()).toBe(t('connectedServices.authModal.notConnectedTitle'));
        expect(page.options().map((option) => option.label)).toEqual([t('sessionInfo.accountManage')]);

        await page.choose(t('sessionInfo.accountManage'));
        expect(push).toHaveBeenCalledWith({
            pathname: '/settings/connected-services/[serviceId]',
            params: { serviceId: 'claude-subscription' },
        });
    });

    it('lets PiggerCode choose until an account is picked, and starts with the picked one', async () => {
        state.connectedServicesV2 = claudeAccounts;
        const page = await openPage('claude');
        expect(page.label()).toBe(AUTOMATIC);
        expect(page.options().map((option) => option.label)).toEqual([
            AUTOMATIC, 'work@example.com', 'key', t('sessionInfo.accountManage'),
        ]);
        expect(page.hook.getCurrent().terminalConnectedServicesPayload).toBeNull();

        await page.choose('work@example.com');
        expect(page.label()).toBe('work@example.com');
        expect(page.hook.getCurrent().terminalAccountAssignmentV1).toMatchObject({
            mode: 'profile', serviceId: 'claude-subscription', profileId: 'work',
        });
        expect(page.hook.getCurrent().terminalConnectedServicesPayload).toEqual({
            v: 1,
            bindingsByServiceId: { 'claude-subscription': { source: 'connected', selection: 'profile', profileId: 'work' } },
        });

        await page.choose(AUTOMATIC);
        expect(page.label()).toBe(AUTOMATIC);
        expect(page.hook.getCurrent().terminalConnectedServicesPayload).toBeNull();
    });

    it('chooses automatically again when the picked account is gone', async () => {
        state.connectedServicesV2 = claudeAccounts;
        const page = await openPage('claude');
        await page.choose('work@example.com');

        state.connectedServicesV2 = [claudeAccounts[1]];
        await page.hook.rerender();
        expect(page.label()).toBe(AUTOMATIC);
        expect(page.hook.getCurrent().terminalConnectedServicesPayload).toBeNull();
    });

    it('offers the Antigravity accounts of the chosen computer with what is left of each', async () => {
        state.agyAccounts = [
            { accountId: 'a', email: 'alice@example.com', meters: [{ meterId: 'gemini-5h', remainingFraction: 0.8, resetAtMs: null }] },
            { accountId: 'b', email: 'bob@example.com', meters: [] },
        ];
        const page = await openPage('agy');
        expect(page.label()).toBe(AUTOMATIC);
        expect(page.options().map((option) => [option.label, option.subtitle])).toEqual([
            [AUTOMATIC, t('sessionInfo.accountAutoSubtitle')],
            ['alice@example.com', t('connectedServices.quota.remaining', { percent: '80%' })],
            ['bob@example.com', undefined],
            [t('sessionInfo.accountManage'), undefined],
        ]);

        await page.choose('bob@example.com');
        expect(page.label()).toBe('bob@example.com');
        expect(page.hook.getCurrent().agyAccountAssignmentV1).toMatchObject({ mode: 'account', accountId: 'b' });
    });
});
