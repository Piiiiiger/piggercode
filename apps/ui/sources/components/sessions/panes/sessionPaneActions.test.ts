import { describe, expect, it } from 'vitest';
import {
    createSessionFileDetailsTab,
    SESSION_DETAILS_PROJECT_MAP_TAB_KEY,
    SESSION_DETAILS_SCM_REVIEW_TAB_KEY,
} from './details/sessionDetailsTabBuilders';
import {
    getSessionReviewSection,
    isSessionDetailsTabInFront,
    openSessionReview,
    selectSessionReviewSection,
    selectSessionRightTab,
    toggleSessionProjectMap,
    toggleSessionReview,
} from './sessionPaneActions';
import { createSessionPaneHarness } from './sessionPaneTestHarness';

describe('session pane rail actions', () => {
    it('reveals an occluded sidebar without deleting Review or closing the selected sidebar tab', () => {
        const pane = createSessionPaneHarness();
        pane.openRight({ tabId: 'files' });
        toggleSessionReview(pane);
        selectSessionRightTab(pane, 'files', true);
        expect(pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'files' });
        expect(pane.scopeState?.details.isOpen).toBe(false);
        expect(pane.scopeState?.details.tabs).toHaveLength(1);
    });
    it('toggles the selected right pane closed and reopens or switches tabs', () => {
        const pane = createSessionPaneHarness();
        selectSessionRightTab(pane, 'files');
        expect(pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'files' });
        selectSessionRightTab(pane, 'files');
        expect(pane.scopeState?.right).toMatchObject({ isOpen: false, activeTabId: 'files' });
        selectSessionRightTab(pane, 'files');
        selectSessionRightTab(pane, 'agents');
        expect(pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'agents' });
    });

    it.each([false, true])('preserves sidebar open=%s when pinning, hiding, and refocusing Review', (rightOpen) => {
        const pane = createSessionPaneHarness();
        if (rightOpen) pane.openRight({ tabId: 'files' });
        const originalRight = pane.scopeState?.right;
        pane.openDetailsTab(createSessionFileDetailsTab('README.md'), { intent: 'pinned' });
        pane.closeDetails();
        toggleSessionReview(pane);
        expect(pane.scopeState?.right).toEqual(originalRight);
        expect(pane.scopeState?.details).toMatchObject({ isOpen: true, activeTabKey: SESSION_DETAILS_SCM_REVIEW_TAB_KEY });
        expect(pane.scopeState?.details.tabs.at(-1)).toMatchObject({ isPinned: true, isPreview: false });
        toggleSessionReview(pane);
        expect(pane.scopeState?.details.isOpen).toBe(false);
        expect(pane.scopeState?.details.tabs).toHaveLength(2);
        expect(pane.scopeState?.right).toEqual(originalRight);
        pane.openDetailsTab(createSessionFileDetailsTab('README.md'), { intent: 'pinned' });
        toggleSessionReview(pane);
        expect(pane.scopeState?.details).toMatchObject({ isOpen: true, activeTabKey: SESSION_DETAILS_SCM_REVIEW_TAB_KEY });
        expect(pane.scopeState?.details.tabs).toHaveLength(2);
    });

    it('brings the project map in front of Review, puts it away with the same action, and keeps both', () => {
        const pane = createSessionPaneHarness();
        toggleSessionReview(pane);
        toggleSessionProjectMap(pane);
        expect(isSessionDetailsTabInFront(pane, SESSION_DETAILS_PROJECT_MAP_TAB_KEY)).toBe(true);
        expect(isSessionDetailsTabInFront(pane, SESSION_DETAILS_SCM_REVIEW_TAB_KEY)).toBe(false);
        expect(pane.scopeState?.details.tabs.at(-1)).toMatchObject({ isPinned: true, isPreview: false });

        toggleSessionProjectMap(pane);
        expect(pane.scopeState?.details.isOpen).toBe(false);
        expect(isSessionDetailsTabInFront(pane, SESSION_DETAILS_PROJECT_MAP_TAB_KEY)).toBe(false);
        toggleSessionReview(pane);
        expect(isSessionDetailsTabInFront(pane, SESSION_DETAILS_SCM_REVIEW_TAB_KEY)).toBe(true);
        expect(pane.scopeState?.details.tabs).toHaveLength(2);
    });

    it('opens Review at the part that was open last, unless it is asked for one', () => {
        const pane = createSessionPaneHarness();
        toggleSessionReview(pane);
        expect(getSessionReviewSection(pane)).toBe('changes');

        selectSessionReviewSection(pane, 'models');
        // The changes page saves its own state whole, also a moment after one has left it.
        pane.setDetailsTabState(SESSION_DETAILS_SCM_REVIEW_TAB_KEY, { scrollTop: 120 });
        pane.closeDetailsTab(SESSION_DETAILS_SCM_REVIEW_TAB_KEY);
        toggleSessionReview(pane);
        expect(getSessionReviewSection(pane)).toBe('models');

        openSessionReview(pane);
        expect(getSessionReviewSection(pane)).toBe('models');
        openSessionReview(pane, 'changes');
        expect(getSessionReviewSection(pane)).toBe('changes');
        expect(isSessionDetailsTabInFront(pane, SESSION_DETAILS_SCM_REVIEW_TAB_KEY)).toBe(true);
        expect(pane.scopeState?.details.tabs).toEqual([expect.objectContaining({ key: SESSION_DETAILS_SCM_REVIEW_TAB_KEY, isPinned: true })]);
    });
});
