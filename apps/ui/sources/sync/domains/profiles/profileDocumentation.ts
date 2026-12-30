import { t } from '@/text';

export type ProfileSetupGuide = Readonly<{ url: string; description: string }>;

/** Where a built-in profile's provider explains its set-up, for the ones that need a page of their own. */
export function getBuiltInProfileSetupGuide(id: string): ProfileSetupGuide | null {
    return id === 'codex'
        ? { url: 'https://developers.openai.com/codex/get-started', description: t('profiles.documentation.codex') }
        : null;
}
