import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY,
    SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY,
    type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

const platform = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: Object.defineProperty({}, 'OS', { get: () => platform.os, enumerable: true }) as never,
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
// Each part has its own tests; here only which of them is on the page, and which one works.
vi.mock('@/components/sessions/files/views/SessionScmReviewDetailsView', () => ({
    SessionScmReviewDetailsView: (props: object) => React.createElement('Changes', props),
}));
vi.mock('@/components/sessions/auditDiscussion/SessionAuditDiscussionSurface', () => ({
    SessionAuditDiscussionSurface: (props: object) => React.createElement('Models', props),
}));

const { SessionReviewDetailsView } = await import('./SessionReviewDetailsView');

async function renderReview() {
    const page = (view: Readonly<{ shown?: boolean; isActive?: boolean }>) => (
        <AppPaneProvider>
            {view.shown === false ? null : <SessionReviewDetailsView sessionId="s1" scopeId="session:s1" isActive={view.isActive !== false} />}
        </AppPaneProvider>
    );
    const screen = await renderScreen(page({}));
    const part = (type: 'Changes' | 'Models') => screen.tree.root.findAllByType(type as never)[0]?.props.isActive as boolean | undefined;
    return {
        screen,
        show: (view: Parameters<typeof page>[0]) => screen.update(page(view)),
        choose: (section: 'changes' | 'models') => screen.pressByTestIdAsync(`session-review-section:${section}`),
        chosen: () => (['changes', 'models'] as const).filter((section) =>
            screen.findByTestId(`session-review-section:${section}`)?.props.accessibilityState.selected),
        /** Whether each part works; undefined = it is not on the page. */
        parts: () => ({ changes: part('Changes'), models: part('Models') }),
    };
}

describe('a session\'s review', () => {
    beforeEach(() => {
        standardCleanup();
        platform.os = 'web';
    });

    it('shows the code changes first, and what the models say once one goes there', async () => {
        const review = await renderReview();
        expect(review.chosen()).toEqual(['changes']);
        expect(review.parts()).toEqual({ changes: true, models: undefined });

        await review.choose('models');
        expect(review.chosen()).toEqual(['models']);
        expect(review.parts()).toEqual({ changes: false, models: true });

        await review.choose('changes');
        expect(review.parts()).toEqual({ changes: true, models: false });
    });

    it('is back at the part that was open last', async () => {
        const review = await renderReview();
        await review.choose('models');
        await review.show({ shown: false });
        await review.show({});
        expect(review.chosen()).toEqual(['models']);
        expect(review.parts()).toEqual({ changes: undefined, models: true });
    });

    it('lets neither part work while another page is in front of it', async () => {
        const review = await renderReview();
        await review.choose('models');
        await review.show({ isActive: false });
        expect(review.parts()).toEqual({ changes: false, models: false });
    });

    it('does not keep the long list of changes behind the models on a phone', async () => {
        platform.os = 'ios';
        const review = await renderReview();
        await review.choose('models');
        expect(review.parts()).toEqual({ changes: undefined, models: true });
        await review.choose('changes');
        expect(review.parts()).toEqual({ changes: true, models: false });
    });

    it('counts at the models what waits for the user, and says so', async () => {
        const originalState = storage.getState();
        const base = createSessionFixture({ id: 's1', active: true });
        const session = {
            ...base,
            metadata: {
                ...base.metadata!,
                [SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY]: { v: 1, mode: 'on', updatedAt: 1 },
                [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: {
                    v: 1, mode: 'on', discussionId: 'audit_1', ledgerRevision: 3, status: 'awaiting_user', tier: 'standard',
                    round: 1, maxRounds: 4, openPointsCount: 0, pendingUserDecisionCount: 2, pendingUserReason: 'disagreement',
                    hasUnackedDirective: false, badges: [], updatedAt: 1,
                } satisfies SessionAuditDiscussionSummaryV1,
            },
        };
        storage.setState({ sessions: { s1: session } } as never);
        try {
            const { screen } = await renderReview();
            expect(screen.findByTestId('session-review-section:models:badge')).not.toBeNull();
            expect(screen.findByTestId('session-review-section:models')?.props.accessibilityLabel).toBe('auditDiscussion.toolbar.awaitingDecision');
            expect(screen.findByTestId('session-review-section:changes:badge')).toBeNull();
        } finally {
            storage.setState(originalState, true);
        }
    });
});
