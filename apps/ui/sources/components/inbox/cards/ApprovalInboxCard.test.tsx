import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }));

import { ApprovalInboxCard } from './ApprovalInboxCard';

type Artifact = React.ComponentProps<typeof ApprovalInboxCard>['artifact'];

const approvalFor = (actionId: string) => ({
    id: 'approval-1',
    title: null,
    header: { v: 2, kind: 'approval_request.v1', title: 'Archive it?', sessions: [], draft: false, status: 'open', actionId },
}) as unknown as Artifact;

describe('ApprovalInboxCard', () => {
    afterEach(() => {
        standardCleanup();
    });

    it.each([
        ['session.archive', 'settingsActions.list.session_archive.title'],
        // An action of a newer version has no name here: its id says more than nothing.
        ['something.newer', 'something.newer'],
    ])('says which action waits for approval: %s', async (actionId, name) => {
        const screen = await renderScreen(<ApprovalInboxCard artifact={approvalFor(actionId)} onPress={() => {}} />);
        expect(screen.findAll((node) => node.props?.subtitle === name).length).toBeGreaterThan(0);
    });
});
