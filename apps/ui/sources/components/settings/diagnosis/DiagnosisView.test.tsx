import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The network: a relay that rejects this sign-in.
vi.mock('@/sync/http/client', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/http/client')>()),
    serverFetch: vi.fn(async () => new Response('{}', { status: 401 })),
}));

const HELPER = 'diagnosis.pasteDoctorJson.helper';
const ERROR = 'diagnosis.pasteDoctorJson.error';

describe('DiagnosisView', () => {
    afterEach(() => {
        standardCleanup();
        storage.setState(storage.getInitialState(), true);
    });

    it('explains the empty field and reports only a text that was pasted', async () => {
        upsertAndActivateServer({ serverUrl: 'https://relay.example.com/' });
        const { DiagnosisView } = await import('./DiagnosisView');
        const screen = await renderScreen(<DiagnosisView />);
        await flushHookEffects();
        expect(screen.getTextContent()).toContain(HELPER);
        expect(screen.getTextContent()).not.toContain(ERROR);

        const check = async () => {
            await act(async () => {
                await screen.findAllByProps({ title: 'diagnosis.pasteDoctorJson.parse' })[0]!.props.onPress();
            });
        };
        await check();
        expect(screen.getTextContent()).not.toContain(ERROR);

        await act(async () => {
            screen.findByTestId('diagnosis-paste-input')!.props.onChangeText('{ not json');
        });
        await check();
        expect(screen.getTextContent()).toContain(ERROR);
    });

    it('says how the relay answered, and nothing before it was asked', async () => {
        upsertAndActivateServer({ serverUrl: 'https://relay.example.com/' });
        const { DiagnosisView } = await import('./DiagnosisView');
        const screen = await renderScreen(<DiagnosisView />);
        await flushHookEffects();
        const relay = () => screen.findAllByProps({ title: 'diagnosis.serverProbe.title' })[0]!.props.detail;
        expect(relay()).toBe('diagnosis.machineRuns.idle');

        await act(async () => {
            await screen.findAllByProps({ title: 'diagnosis.actions.run' })[0]!.props.onPress();
        });
        expect(relay()).toBe('diagnosis.serverProbe.states.auth_error');
    });
});
