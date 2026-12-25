import { afterEach, describe, expect, it } from 'vitest';

import { listActionSpecs } from '@piggercode/protocol';

import { setPreferredLanguageFromSettings, t } from '@/text';

import { actionTextKeys, resolveActionTitle } from './actionTexts';

const ACTION_IDS = listActionSpecs().map((spec) => spec.id);

describe('actionTexts', () => {
    afterEach(() => {
        setPreferredLanguageFromSettings(null);
    });

    it('names and describes every action in the language of the app', () => {
        setPreferredLanguageFromSettings('zh-Hans');
        const missing = ACTION_IDS.filter((id) => {
            const keys = actionTextKeys(id);
            return ![t(keys.title), t(keys.description)].every((text) => /\p{Script=Han}/u.test(text));
        });
        expect(missing).toEqual([]);

        setPreferredLanguageFromSettings('en');
        expect(ACTION_IDS.filter((id) => /\p{Script=Han}/u.test(t(actionTextKeys(id).title)))).toEqual([]);
    });

    it('gives no two actions the same name', () => {
        setPreferredLanguageFromSettings('zh-Hans');
        const names = ACTION_IDS.map((id) => t(actionTextKeys(id).title));
        expect(new Set(names).size).toBe(names.length);
    });

    it('knows the name of an id from elsewhere only when it is an action of this app', () => {
        expect(resolveActionTitle('session.archive')).toBe(t('settingsActions.list.session_archive.title'));
        expect(resolveActionTitle('session.archived')).toBeNull();
    });
});
