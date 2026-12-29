import type { PromptInvocationBehaviorV1 } from '@piggercode/protocol';

export function shouldInsertPromptInvocationOnAutocompleteSelect(
    behavior: PromptInvocationBehaviorV1,
): boolean {
    return behavior === 'insert';
}
