import { afterEach, describe, expect, it } from 'vitest';

import { setPreferredLanguageFromSettings } from '@/text';

import { resolveConnectedServiceOauthPasteCopy } from './resolveConnectedServiceOauthPasteCopy';

describe('resolveConnectedServiceOauthPasteCopy', () => {
    afterEach(() => { setPreferredLanguageFromSettings(null); });

    it.each(['claude-subscription', 'openai-codex'] as const)('speaks the language that is chosen after loading (%s)', (service) => {
        setPreferredLanguageFromSettings('zh-Hans');

        const { connectWebDescription, pasteRedirectUrlPromptBody, missingStateError } = resolveConnectedServiceOauthPasteCopy(service);

        for (const text of [connectWebDescription, pasteRedirectUrlPromptBody, missingStateError]) expect(text).toMatch(/[\u4e00-\u9fff]/);
    });
});
