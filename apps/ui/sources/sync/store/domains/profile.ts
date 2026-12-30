import type { Profile } from '../../domains/profiles/profile';
import { profileDefaults } from '../../domains/profiles/profile';
import type { ServerAccountScope } from '../../domains/scope/serverAccountScope';
import { areServerAccountScopesEqual } from '../../domains/scope/serverAccountScope';
import {
    loadAccountProfile,
    prepareAccountProfileScopeForActivation,
    saveAccountProfile,
} from '../../domains/state/accountProfilePersistence';
import { loadProfile, saveProfile } from '../../domains/state/persistence';

import type { StoreGet, StoreSet } from './_shared';

export type ProfileDomain = {
    profile: Profile;
    profileScope: ServerAccountScope | null;
    /** The relay's last answer about this account arrived. Otherwise the profile is only what this device remembers. */
    profileIsCurrent: boolean;
    activateProfileScope: (scope: ServerAccountScope, legacyScopes?: readonly ServerAccountScope[]) => void;
    clearProfileScope: () => void;
    applyProfile: (profile: Profile) => void;
    /** Takes in what the relay answered when it was asked for the account. */
    applyProfileForScope: (scope: ServerAccountScope, profile: Profile) => void;
    noteProfileReadFailed: () => void;
};

export function createProfileDomain<S extends ProfileDomain>({
    set,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
}): ProfileDomain {
    const profile = loadProfile();

    return {
        profile,
        profileScope: null,
        profileIsCurrent: false,
        activateProfileScope: (scope, legacyScopes = []) =>
            set((state) => {
                prepareAccountProfileScopeForActivation(scope, legacyScopes);
                return {
                    ...state,
                    profile: loadAccountProfile(scope),
                    profileScope: scope,
                    profileIsCurrent: false,
                };
            }),
        clearProfileScope: () =>
            set((state) => ({
                ...state,
                profile: { ...profileDefaults },
                profileScope: null,
                profileIsCurrent: false,
            })),
        applyProfile: (nextProfile) =>
            set((state) => {
                if (state.profileScope) {
                    saveAccountProfile(state.profileScope, nextProfile);
                } else {
                    saveProfile(nextProfile);
                }
                return {
                    ...state,
                    profile: nextProfile,
                };
            }),
        applyProfileForScope: (scope, nextProfile) =>
            set((state) => {
                saveAccountProfile(scope, nextProfile);
                if (!areServerAccountScopesEqual(state.profileScope, scope)) {
                    return state;
                }
                return {
                    ...state,
                    profile: nextProfile,
                    profileIsCurrent: true,
                };
            }),
        noteProfileReadFailed: () => set((state) => ({ ...state, profileIsCurrent: false })),
    };
}
