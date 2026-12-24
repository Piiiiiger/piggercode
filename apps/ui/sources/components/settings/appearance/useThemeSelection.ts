import * as React from 'react';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useLocalSettingMutable } from '@/sync/domains/state/storage';
import { DEFAULT_THEME_PROFILES_LOCAL_STATE } from '@/theme/profiles/themeProfilePersistence';
import { changeThemeSelection as applyThemeSelectionChange, type ThemeSelection } from '@/theme/profiles/themeProfileRuntime';
import type { ThemeProfilesLocalStateV1 } from '@/theme/profiles/themeProfileTypes';

export type ChangeThemeSelection = (
    change: (current: ThemeSelection) => ThemeSelection,
    options?: Readonly<{ animate?: boolean }>,
) => Promise<void>;

/** This device's theme settings, and how a settings page changes them. */
export function useThemeSelection(): Readonly<{
    selection: ThemeSelection;
    changeThemeSelection: ChangeThemeSelection;
    /** For a change that leaves the look alone, such as adding a theme that is not in use yet. */
    setThemeProfiles: (themeProfiles: ThemeProfilesLocalStateV1) => void;
}> {
    const reduceMotion = useReducedMotionPreference();
    const [themePreference, setThemePreference] = useLocalSettingMutable('themePreference');
    const [storedThemeProfiles, setThemeProfiles] = useLocalSettingMutable('themeProfiles');
    const themeProfiles = storedThemeProfiles ?? DEFAULT_THEME_PROFILES_LOCAL_STATE;
    const selection = React.useMemo((): ThemeSelection => ({ themePreference, themeProfiles }), [themePreference, themeProfiles]);
    const latestSelectionRef = React.useRef(selection);
    React.useEffect(() => {
        latestSelectionRef.current = selection;
    }, [selection]);

    const changeThemeSelection = React.useCallback<ChangeThemeSelection>((change, options) => applyThemeSelectionChange({
        change,
        loadSelection: () => latestSelectionRef.current,
        saveSelection: (next) => {
            latestSelectionRef.current = next;
            setThemePreference(next.themePreference);
            setThemeProfiles(next.themeProfiles);
        },
        animate: options?.animate ?? true,
        reduceMotion,
    }), [reduceMotion, setThemePreference, setThemeProfiles]);

    return { selection, changeThemeSelection, setThemeProfiles };
}
