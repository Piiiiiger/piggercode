import * as React from 'react';
import { useIsFocused } from '@react-navigation/native';

import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import type { SessionDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import {
    useNewSessionDraftAutoPersist,
    type NewSessionDraftTextSource,
} from '@/components/sessions/new/hooks/useNewSessionDraftAutoPersist';

export function useNewSessionDraftPersistence(params: Readonly<{
    buildCurrentPersistedDraft: () => NewSessionDraft;
    stageDraftIfEnabled: (draft: NewSessionDraft) => void;
    persistDraftIfEnabled: (draft: NewSessionDraft) => void;
    draftPersistenceEnabled: boolean;
    draftText?: NewSessionDraftTextSource;
    draftChangeKey: string;
    savedDraft: SessionDraftSnapshot | null;
}>): void {
    const persistDraftNow = React.useCallback(() => {
        params.persistDraftIfEnabled(params.buildCurrentPersistedDraft());
    }, [params.buildCurrentPersistedDraft, params.persistDraftIfEnabled]);
    const stageDraftNow = React.useCallback(() => {
        params.stageDraftIfEnabled(params.buildCurrentPersistedDraft());
    }, [params.buildCurrentPersistedDraft, params.stageDraftIfEnabled]);

    // Only the focused new-session screen instance may auto-persist the shared scoped
    // draft: an unfocused instance (stacked /new modal, screen behind a picker) holds a
    // stale prompt and persisting it would clobber the focused instance's live typing.
    const isFocused = useIsFocused();

    useNewSessionDraftAutoPersist({
        stageDraftNow,
        persistDraftNow,
        persistenceEnabled: params.draftPersistenceEnabled,
        draftText: params.draftText,
        draftChangeKey: params.draftChangeKey,
        savedDraft: params.savedDraft,
        persistOnMount: false,
        focused: isFocused,
    });
}
