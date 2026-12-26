/** @vitest-environment jsdom */
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';

const textSize = vi.hoisted(() => ({ scale: 1 }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@/sync/store/hooks', () => ({ useLocalSetting: () => textSize.scale }));

/** The type jsdom has without a name for it: the one whose groups of rules take new rules. */
function groupingRule(): unknown {
    let prototype: object = CSSMediaRule.prototype;
    while (!Object.hasOwn(prototype, 'insertRule')) prototype = Object.getPrototypeOf(prototype);
    return { prototype };
}

describe('the text size of the page', () => {
    let group: CSSMediaRule;
    const addClass = (name: string, css: string) => { group.insertRule(`.${name}{${css}}`, group.cssRules.length); };
    const scaledClasses = () => (document.getElementById('happier-ui-font-scale-overrides')?.textContent ?? '').match(/unistyles_\w+/g) ?? [];
    const soon = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });

    beforeEach(() => {
        vi.stubGlobal('CSSGroupingRule', groupingRule());
        const sheet = document.head.appendChild(document.createElement('style')).sheet!;
        sheet.insertRule('@media all{}', 0);
        group = sheet.cssRules[0] as CSSMediaRule;
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        document.head.replaceChildren();
    });

    it('scales the classes of texts, also of those that come later, and looks for none at the normal size', async () => {
        const { useWebUiFontScale } = await import('./useWebUiFontScale');
        addClass('unistyles_first', 'font-size:14px');
        const hook = await renderHook(() => useWebUiFontScale());
        await soon();
        expect(scaledClasses()).toEqual([]);

        textSize.scale = 1.1;
        await hook.rerender();
        await soon();
        expect(scaledClasses()).toEqual(['unistyles_first']);
        expect(document.documentElement.style.getPropertyValue('--happier-ui-font-scale')).toBe('1.1');

        addClass('unistyles_later', 'font-size:12px');
        await soon();
        expect(scaledClasses()).toEqual(['unistyles_first', 'unistyles_later']);
    });
});
