import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENTS_CORE } from '@piggercode/agents';
import { AccountProfileSchema } from '@piggercode/protocol';

import { resolveNewSessionAccountChoice } from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import type { SelectionListOption } from '@/components/ui/selectionList';
import { renderHook } from '@/dev/testkit';
import { t } from '@/text';

const state = vi.hoisted(() => ({
    connectedServicesV2: [] as unknown[],
    agyAccounts: [] as unknown[],
    dataIsCurrent: true,
    defaultAuth: undefined as unknown,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

// What the relay and the chosen computer answer.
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
        state.dataIsCurrent = true;
        state.defaultAuth = undefined;
    });

    async function openPage(agentId: 'claude' | 'codex' | 'agy', draft: Record<string, unknown> | null = null) {
        const { useNewSessionAccountAssignmentChip } = await import('./useNewSessionAccountAssignmentChip');
        const hook = await renderHook(() => {
            const [agentOptionState, setAgentOptionState] = React.useState<Record<string, unknown> | null>(draft);
            const accountProfileConnectedServicesV2 = AccountProfileSchema.shape.connectedServicesV2.parse(state.connectedServicesV2);
            const settings = {
                connectedServicesProfileLabelByKey: {},
                connectedServicesDefaultProfileByServiceId: {},
                connectedServicesDefaultAuthByAgentIdV1: state.defaultAuth,
            };
            const accountChoice = resolveNewSessionAccountChoice({
                agentId,
                agentCore: AGENTS_CORE[agentId],
                agentOptionState,
                accountProfileConnectedServicesV2,
                accountDataIsCurrent: state.dataIsCurrent,
                settings,
                connectedServicesFeatureEnabled: true,
                accountGroupsFeatureEnabled: true,
                profileChosen: false,
                resumesConversation: false,
            });
            return {
                accountChoice,
                ...useNewSessionAccountAssignmentChip({
                    agentId,
                    targetMachineId: 'machine-1',
                    connectedServicesFeatureEnabled: true,
                    accountProfileConnectedServicesV2,
                    accountChoice,
                    agentOptionState,
                    settings,
                    router: { push },
                    setAgentOptionStateForCurrentAgent: (key, value) => setAgentOptionState((previous) => ({ ...previous, [key]: value })),
                    onThirdPartyLeft: vi.fn(),
                }),
            };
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
            ticked: () => options()
                .filter((option) => (option.icon as React.ReactElement<{ name?: string }> | undefined)?.props.name === 'check-circle')
                .map((option) => option.label),
            cost: () => hook.getCurrent().accountCostBadge?.label ?? null,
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
    const thirdPartyAccounts = {
        serviceId: 'anthropic-compatible',
        profiles: [{ profileId: 'other', status: 'connected', kind: 'token', providerAccountId: 'https://api.example.com/anthropic' }],
    };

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
        expect(page.ticked()).toEqual([AUTOMATIC]);

        await page.choose('work@example.com');
        expect(page.label()).toBe('work@example.com');
        expect(page.ticked()).toEqual(['work@example.com']);
        expect(page.hook.getCurrent().accountChoice.assignment).toMatchObject({
            mode: 'profile', serviceId: 'claude-subscription', profileId: 'work',
        });

        await page.choose(AUTOMATIC);
        expect(page.label()).toBe(AUTOMATIC);
        expect(page.ticked()).toEqual([AUTOMATIC]);
    });

    it('keeps the picked account and says so when it is gone, instead of quietly taking another', async () => {
        state.connectedServicesV2 = claudeAccounts;
        const page = await openPage('claude');
        await page.choose('key');
        expect(page.cost()).toBe(t('sessionInfo.accountBilledByUse', { account: 'key' }));

        state.connectedServicesV2 = [claudeAccounts[0]];
        await page.hook.rerender();
        expect(page.label()).toBe(t('sessionInfo.accountUnavailable'));
        expect(page.ticked()).toEqual([]);
        expect(page.cost()).toBeNull();
        expect(page.hook.getCurrent().accountChoice.assignment).toMatchObject({ mode: 'profile', profileId: 'key' });

        // Offline this device only remembers what the accounts were.
        state.dataIsCurrent = false;
        await page.hook.rerender();
        expect(page.label()).toBe('key');
    });

    it('says who bills the session, however the account was chosen', async () => {
        state.connectedServicesV2 = [claudeAccounts[1], thirdPartyAccounts];
        const page = await openPage('claude');
        expect(page.label()).toBe('key');
        expect(page.ticked()).toEqual([AUTOMATIC]);
        expect(page.cost()).toBe(t('sessionInfo.accountBilledByUse', { account: 'key' }));

        await page.choose('api.example.com');
        expect(page.cost()).toBe(t('sessionInfo.accountBilledByThirdParty', { account: 'api.example.com' }));

        state.connectedServicesV2 = claudeAccounts;
        state.defaultAuth = {
            v: 1,
            bindingsByAgentId: { claude: { v: 1, bindingsByServiceId: { anthropic: { source: 'connected', selection: 'profile', profileId: 'key' } } } },
        };
        const withDefault = await openPage('claude');
        expect(withDefault.label()).toBe('key');
        expect(withDefault.ticked()).toEqual(['key']);
        expect(withDefault.cost()).toBe(t('sessionInfo.accountBilledByUse', { account: 'key' }));
        await withDefault.choose('work@example.com');
        expect(withDefault.cost()).toBeNull();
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
