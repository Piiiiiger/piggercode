import { ActionIdSchema, type ActionId } from '@piggercode/protocol';

import { t, type TranslationKeyNoParams } from '@/text';

/** `session.usageLimit.checkNow` → `session_usageLimit_checkNow`: the dots of an id would read as levels of a text key. */
type ActionTextName<Id extends string> = Id extends `${infer Head}.${infer Rest}`
    ? `${Head}_${ActionTextName<Rest>}`
    : Id;

/**
 * What people read for an action. The titles and descriptions in the action specs are written for
 * agents, in English only; a new action does not compile here until the text files name it.
 */
export function actionTextKeys(actionId: ActionId): Readonly<{
    title: TranslationKeyNoParams;
    description: TranslationKeyNoParams;
}> {
    const name = actionId.replaceAll('.', '_') as ActionTextName<ActionId>;
    return {
        title: `settingsActions.list.${name}.title`,
        description: `settingsActions.list.${name}.description`,
    };
}

/** The name for an id that came from a machine or another client; null when this app does not know the action. */
export function resolveActionTitle(actionId: string): string | null {
    const known = ActionIdSchema.safeParse(actionId);
    return known.success ? t(actionTextKeys(known.data).title) : null;
}
