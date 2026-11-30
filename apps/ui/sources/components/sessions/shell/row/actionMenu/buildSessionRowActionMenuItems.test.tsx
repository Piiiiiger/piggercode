import { describe, expect, it } from 'vitest';

import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import {
    SESSION_ACTION_ARCHIVE_ID,
    SESSION_ACTION_DELETE_ID,
    SESSION_ACTION_SET_ATTENTION_STANDING_ID,
    SESSION_ACTION_MARK_UNREAD_ID,
    SESSION_ACTION_MOVE_TO_FOLDER_ID,
    SESSION_ACTION_RENAME_ID,
    SESSION_ACTION_STOP_ID,
} from '@/components/sessions/actions/sessionActionIds';

import {
    buildSessionRowMoreMenuItems,
    insertSessionRowAccountMenuItem,
    SESSION_ROW_ACCOUNT_MENU_ITEM_ID,
} from './buildSessionRowActionMenuItems';

describe('buildSessionRowMoreMenuItems', () => {
    it('allows an on-demand move picker without precomputed destination menu items', () => {
        const target = createSessionActionTarget({
            session: { id: 'session_1', active: false, createdAt: 1, metadata: null,
                seq: 0, updatedAt: 1, activeAt: 1, metadataVersion: 1, agentStateVersion: 1,
                thinking: false, thinkingAt: 0, presence: 1 },
            serverId: 'server_1', currentUserId: null, isConnected: true, isPinned: false,
        });
        const move = buildSessionRowMoreMenuItems({ target, iconColor: '#999', canMoveToFolder: true })
            .find((item) => item.id === SESSION_ACTION_MOVE_TO_FOLDER_ID);
        expect(move).toMatchObject({ disabled: false });
    });

    it('composes shared session actions with the row move-to-folder action', () => {
        const session: SessionListRenderableSession = {
            id: 'session_1',
            active: true,
            archivedAt: null,
            owner: 'user_1',
            accessLevel: undefined,
            seq: 4,
            lastViewedSessionSeq: 4,
            latestTurnStatus: 'completed',
            createdAt: 1,
            updatedAt: 1,
            activeAt: 1,
            metadataVersion: 1,
            agentStateVersion: 1,
            metadata: null,
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        };
        const target = createSessionActionTarget({
            session,
            serverId: 'server_1',
            currentUserId: 'user_1',
            isConnected: true,
            isPinned: false,
        });

        const items = buildSessionRowMoreMenuItems({
            target,
            iconColor: '#999',
            canMoveToFolder: true,
        });

        expect(items.map((item) => item.id)).toEqual([
            SESSION_ACTION_RENAME_ID,
            SESSION_ACTION_MARK_UNREAD_ID,
            SESSION_ACTION_STOP_ID,
            SESSION_ACTION_ARCHIVE_ID,
            SESSION_ACTION_MOVE_TO_FOLDER_ID,
            SESSION_ACTION_DELETE_ID,
        ]);
        expect(items.find((item) => item.id === SESSION_ACTION_MOVE_TO_FOLDER_ID)?.disabled).toBe(false);
    });

    it('places contextual items after frequent session actions', () => {
        const session: SessionListRenderableSession = {
            id: 'session_1',
            active: false,
            archivedAt: null,
            owner: 'user_1',
            accessLevel: undefined,
            seq: 4,
            lastViewedSessionSeq: 4,
            latestTurnStatus: 'completed',
            createdAt: 1,
            updatedAt: 1,
            activeAt: 1,
            metadataVersion: 1,
            agentStateVersion: 1,
            metadata: null,
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        };
        const target = createSessionActionTarget({
            session,
            serverId: 'server_1',
            currentUserId: 'user_1',
            isConnected: true,
            isPinned: false,
        });

        const items = buildSessionRowMoreMenuItems({
            target,
            iconColor: '#999',
            canMoveToFolder: false,
            leadingItems: [
                { id: 'session.copyDebugInformation', title: 'Copy information' },
            ],
        });

        expect(items.map((item) => item.id)).toEqual([
            SESSION_ACTION_RENAME_ID,
            SESSION_ACTION_MARK_UNREAD_ID,
            'session.copyDebugInformation',
            SESSION_ACTION_ARCHIVE_ID,
            SESSION_ACTION_DELETE_ID,
        ]);
    });

    it('ends with Delete in red, for a running session too', () => {
        const session: SessionListRenderableSession = {
            id: 'session_1', active: false, archivedAt: null, owner: 'user_1', accessLevel: undefined,
            seq: 4, lastViewedSessionSeq: 4, latestTurnStatus: 'completed', createdAt: 1, updatedAt: 1, activeAt: 1,
            metadataVersion: 1, agentStateVersion: 1, metadata: null, thinking: false, thinkingAt: 0, presence: 1,
        };
        const deleteItem = (overrides: Partial<SessionListRenderableSession>, isConnected: boolean) => buildSessionRowMoreMenuItems({
            target: createSessionActionTarget({
                session: { ...session, ...overrides },
                serverId: 'server_1',
                currentUserId: 'user_1',
                isConnected,
                isPinned: false,
            }),
            iconColor: '#999',
            dangerIconColor: '#c00',
        }).find((item) => item.id === SESSION_ACTION_DELETE_ID);

        expect(deleteItem({}, false)).toMatchObject({ destructive: true });
        const stoppedItems = buildSessionRowMoreMenuItems({
            target: createSessionActionTarget({ session, serverId: 'server_1', currentUserId: 'user_1', isConnected: false, isPinned: false }),
            iconColor: '#999',
            canMoveToFolder: true,
        });
        expect(stoppedItems.at(-1)?.id).toBe(SESSION_ACTION_DELETE_ID);

        // A running session is stopped first when deleted.
        expect(deleteItem({ active: true }, true)).toMatchObject({ destructive: true });
        expect(deleteItem({ owner: 'user_2', accessLevel: 'edit' }, false)).toBeUndefined();
    });

    it('puts frequent session actions first and offers a concise reminder submenu', () => {
        const session: SessionListRenderableSession = {
            id: 'session_attention',
            active: true,
            archivedAt: null,
            owner: 'user_1',
            accessLevel: undefined,
            seq: 4,
            lastViewedSessionSeq: 4,
            latestTurnStatus: 'completed',
            createdAt: 1,
            updatedAt: 1,
            activeAt: 1,
            metadataVersion: 1,
            agentStateVersion: 1,
            metadata: null,
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        };
        const target = createSessionActionTarget({
            session,
            serverId: 'server_1',
            currentUserId: 'user_1',
            isConnected: true,
            attentionStandingEnabled: true,
            attentionStanding: false,
        });

        const items = buildSessionRowMoreMenuItems({
            target,
            iconColor: '#999',
            canMoveToFolder: false,
            reminderPresets: [
                { rule: { kind: 'relative_day', daysAhead: 1, minuteOfDay: 14 * 60 } },
            ],
            leadingItems: [{ id: 'session.fork', title: 'Fork session' }],
        });

        expect(items.map((item) => item.id)).toEqual([
            SESSION_ACTION_RENAME_ID,
            SESSION_ACTION_MARK_UNREAD_ID,
            SESSION_ACTION_SET_ATTENTION_STANDING_ID,
            'attention-reminder',
            'session.fork',
            SESSION_ACTION_STOP_ID,
            SESSION_ACTION_ARCHIVE_ID,
            SESSION_ACTION_DELETE_ID,
        ]);
        const reminder = items.find((item) => item.id === 'attention-reminder');
        expect(reminder?.subtitle).toBeUndefined();
        expect(reminder?.submenu?.items.map((item) => item.id)).toEqual([
            'attention-reminder:3600000',
            'attention-reminder:10800000',
            'attention-reminder:tomorrow',
            'attention-reminder:next-week',
            'attention-reminder:preset:relative_day:1:840',
            'attention-reminder:custom',
            'attention-reminder:manage-presets',
        ]);
    });

    it('shows an existing reminder in the parent, checks the exact choice, and offers removal', () => {
        const session: SessionListRenderableSession = {
            id: 'session_attention', active: true, archivedAt: null, owner: 'user_1', accessLevel: undefined,
            seq: 4, lastViewedSessionSeq: 4, latestTurnStatus: 'completed', createdAt: 1, updatedAt: 1,
            activeAt: 1, metadataVersion: 1, agentStateVersion: 1, metadata: null, thinking: false, thinkingAt: 0, presence: 1,
        };
        const target = createSessionActionTarget({
            session, serverId: 'server_1', currentUserId: 'user_1', isConnected: true,
            attentionStandingEnabled: true, attentionStanding: false,
        });
        const nowMs = new Date(2026, 8, 8, 14, 30).getTime();
        const remindAt = new Date(2026, 8, 9, 14, 0).getTime();

        const items = buildSessionRowMoreMenuItems({
            target,
            iconColor: '#999',
            reminder: { state: 'scheduled', remindAt },
            reminderNowMs: nowMs,
            reminderPresets: [{ rule: { kind: 'relative_day', daysAhead: 1, minuteOfDay: 14 * 60 } }],
        });
        const reminder = items.find((item) => item.id === 'attention-reminder');

        expect(reminder?.title).toContain('·');
        expect(reminder?.submenu?.items.find((item) => item.id === 'attention-reminder:preset:relative_day:1:840')?.rightElement)
            .toBeDefined();
        expect(reminder?.submenu?.items.at(-1)?.id).toBe('attention-reminder:remove');
    });

    it('inserts a checked exact timestamp when the current reminder is not a preset', () => {
        const session = {
            id: 'session_custom', active: false, archivedAt: null, owner: 'user_1', accessLevel: undefined,
            seq: 4, lastViewedSessionSeq: 4, latestTurnStatus: 'completed', createdAt: 1, updatedAt: 1,
            activeAt: 1, metadataVersion: 1, agentStateVersion: 1, metadata: null, thinking: false, thinkingAt: 0, presence: 1,
        } as SessionListRenderableSession;
        const target = createSessionActionTarget({
            session, serverId: 'server_1', currentUserId: 'user_1', isConnected: true,
            attentionStandingEnabled: true, attentionStanding: false,
        });
        const reminder = buildSessionRowMoreMenuItems({
            target,
            iconColor: '#999',
            reminder: { state: 'scheduled', remindAt: 2_000_000 },
            reminderNowMs: 1_000_000,
        }).find((item) => item.id === 'attention-reminder');

        expect(reminder?.submenu?.items[0]?.id).toBe('attention-reminder:current');
        expect(reminder?.submenu?.items[0]?.rightElement).toBeDefined();
    });

    it('places the conversation account submenu right after attention/reminder actions and before stop/archive/delete', () => {
        const session: SessionListRenderableSession = {
            id: 'session_agy',
            active: true,
            archivedAt: null,
            owner: 'user_1',
            accessLevel: undefined,
            seq: 4,
            lastViewedSessionSeq: 4,
            latestTurnStatus: 'completed',
            createdAt: 1,
            updatedAt: 1,
            activeAt: 1,
            metadataVersion: 1,
            agentStateVersion: 1,
            metadata: { path: '/repo', flavor: 'agy', nativeTerminal: true },
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        };
        const target = createSessionActionTarget({
            session,
            serverId: 'server_1',
            currentUserId: 'user_1',
            isConnected: true,
            attentionStandingEnabled: true,
            attentionStanding: false,
        });

        const accountSubitems = [
            { id: 'agy:auto', title: 'Auto assign' },
            { id: 'agy:a', title: 'a · alice@x.com' },
            { id: 'agy:manage', title: 'Manage accounts…' },
        ];
        const items = buildSessionRowMoreMenuItems({
            target,
            iconColor: '#999',
            canMoveToFolder: false,
            accountMenu: {
                available: true,
                pillLabel: 'Auto · a · alice@x.com',
                items: accountSubitems,
            },
        });

        expect(items.map((item) => item.id)).toEqual([
            SESSION_ACTION_RENAME_ID,
            SESSION_ACTION_MARK_UNREAD_ID,
            SESSION_ACTION_SET_ATTENTION_STANDING_ID,
            'attention-reminder',
            SESSION_ROW_ACCOUNT_MENU_ITEM_ID,
            SESSION_ACTION_STOP_ID,
            SESSION_ACTION_ARCHIVE_ID,
            SESSION_ACTION_DELETE_ID,
        ]);
        const accountItem = items.find((item) => item.id === SESSION_ROW_ACCOUNT_MENU_ITEM_ID);
        expect(accountItem).toMatchObject({
            subtitle: 'Auto · a · alice@x.com',
            submenu: {
                items: accountSubitems,
                maxWidthCap: 320,
            },
        });

        const contextItemsWithLeadingActions = insertSessionRowAccountMenuItem({
            items: [
                { id: 'selection.select', title: 'Select' },
                { id: 'ui.session.pin', title: 'Pin' },
                ...buildSessionRowMoreMenuItems({ target, iconColor: '#999', canMoveToFolder: false }),
            ],
            accountMenu: {
                available: true,
                pillLabel: 'Auto · a · alice@x.com',
                items: accountSubitems,
                submenuPlacement: 'bottom',
            },
            iconColor: '#999',
        });
        expect(contextItemsWithLeadingActions.map((item) => item.id)).toEqual([
            'selection.select',
            'ui.session.pin',
            SESSION_ACTION_RENAME_ID,
            SESSION_ACTION_MARK_UNREAD_ID,
            SESSION_ACTION_SET_ATTENTION_STANDING_ID,
            'attention-reminder',
            SESSION_ROW_ACCOUNT_MENU_ITEM_ID,
            SESSION_ACTION_STOP_ID,
            SESSION_ACTION_ARCHIVE_ID,
            SESSION_ACTION_DELETE_ID,
        ]);
        expect(contextItemsWithLeadingActions.find((item) => item.id === SESSION_ROW_ACCOUNT_MENU_ITEM_ID)?.submenu?.placement)
            .toBe('bottom');
    });
});
