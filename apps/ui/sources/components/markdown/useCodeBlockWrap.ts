import * as React from 'react';

import { useSetting } from '@/sync/domains/state/storage';

/** Whether a fenced code block wraps its lines: the account's default until the user presses the block's own switch. */
export function useCodeBlockWrap(): readonly [boolean, (wrapped: boolean) => void] {
    const defaultWrapped = useSetting('wrapChatCodeBlocks') === true;
    const [choice, setChoice] = React.useState<boolean | null>(null);
    return [choice ?? defaultWrapped, setChoice];
}
