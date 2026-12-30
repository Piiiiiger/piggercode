import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountProfileSchema } from '@piggercode/protocol';

import type { SelectionListOption } from '@/components/ui/selectionList';
import { standardCleanup } from '@/dev/testkit';
import type { NewSessionScreenModel } from './newSessionScreenModelTypes';

import {
    accountProfileState,
    enabledFeaturesState,
    persistedDraft,
    preflightModelsArgsRef,
    renderNewSessionScreenModel,
    resetDraftPersistenceState,
    settingsState,
    settleNewSessionScreenModel,
    targetServerState,
    useCreateNewSessionArgsRef,
} from './__tests__/draftPersistenceTestEnvironment';

const officialKey = { serviceId: 'anthropic', profiles: [{ profileId: 'key', status: 'connected', kind: 'token' }] };
const thirdParty = {
    serviceId: 'anthropic-compatible',
    profiles: [{ profileId: 'other', status: 'connected', kind: 'token', providerAccountId: 'https://api.example.com' }],
};

/** The whole page: whatever it shows, asks the machine and sends at the start names one and the same account. */
describe('useNewSessionScreenModel (account)', () => {
    let model: NewSessionScreenModel;
    const render = async (...services: unknown[]) => {
        accountProfileState.value = { connectedServicesV2: AccountProfileSchema.shape.connectedServicesV2.parse(services) };
        return await renderNewSessionScreenModel((next) => { model = next as NewSessionScreenModel; });
    };
    const startOptions = () => useCreateNewSessionArgsRef.current?.agentNewSessionOptions;
    const connectedTo = (serviceId: string, profileId: string) => ({
        v: 1,
        bindingsByServiceId: expect.objectContaining({ [serviceId]: { source: 'connected', selection: 'profile', profileId } }),
    });

    beforeEach(async () => {
        await resetDraftPersistenceState();
        enabledFeaturesState.value = ['connectedServices'];
        targetServerState.targetServerId = 'server-a';
    });
    afterEach(() => standardCleanup());

    it('starts with the key account of someone who has no subscription, and says who sends the bill', async () => {
        await render(officialKey);
        expect(startOptions()).toEqual({ connectedServices: connectedTo('anthropic', 'key') });
        expect(preflightModelsArgsRef.current?.connectedServices).toEqual(connectedTo('anthropic', 'key'));
        expect(model.accountCostBadge?.label).toBe('sessionInfo.accountBilledByUse');
    });

    it('takes nothing for granted about the accounts of another relay', async () => {
        targetServerState.targetServerId = 'server-b';
        await render(officialKey);
        expect(startOptions()).toBeNull();
        expect(model.accountCostBadge).toBeNull();
    });

    it('takes no model along from one provider to another, and remembers none of a third party', async () => {
        persistedDraft.modelMode = 'claude-opus-5-6';
        const page = await render(
            { serviceId: 'claude-subscription', profiles: [{ profileId: 'mine', status: 'connected' }] },
            thirdParty,
        );
        const currentModel = () => useCreateNewSessionArgsRef.current?.modelMode;
        const setModel = (modelId: string) => act(async () => {
            if (model.variant === 'simple') model.simpleProps.setModelMode?.(modelId);
        });
        const pick = async (optionId: string) => {
            const popover = model.variant === 'simple'
                ? model.simpleProps.agentInputExtraActionChips?.find((chip) => chip.controlId === 'connectedServices')?.collapsedContentPopover
                : undefined;
            if (typeof popover?.renderContent !== 'function') throw new Error('The page offers no accounts');
            const list = popover.renderContent({ requestClose: () => {}, maxHeight: 400 }) as React.ReactElement<{
                rootStep: { sections: readonly [{ options: readonly SelectionListOption[] }] };
            }>;
            await act(async () => { list.props.rootStep.sections[0].options.find((option) => option.id === optionId)?.onSelect?.(); });
            await settleNewSessionScreenModel();
        };
        expect(currentModel()).toBe('claude-opus-5-6');

        await pick('terminal-account:anthropic-compatible:other');
        expect(startOptions()).toMatchObject({ connectedServices: connectedTo('anthropic-compatible', 'other') });
        expect(currentModel()).toBe('default');

        await setModel('glm-5.4[1m]');
        expect(currentModel()).toBe('glm-5.4[1m]');
        await pick('terminal-account:auto');
        expect(currentModel()).toBe('default');

        await page.unmount();
        expect(JSON.stringify(settingsState)).not.toContain('glm-5.4');
    });
});
