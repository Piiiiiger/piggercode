import { describe, expect, it } from 'vitest';
import {
    computeAgentInputDefaultMaxHeight,
    computeAgentInputKeyboardOpenVariableSectionMaxHeight,
    computeMeasuredPanelInputMaxHeight,
    computeNewSessionComposerPanelMaxHeight,
} from './inputMaxHeight';

describe('inputMaxHeight', () => {
    it('reduces default max height when keyboard is open (native)', () => {
        const closed = computeAgentInputDefaultMaxHeight({ platform: 'ios', screenHeight: 800, keyboardHeight: 0 });
        const open = computeAgentInputDefaultMaxHeight({ platform: 'ios', screenHeight: 800, keyboardHeight: 300 });
        expect(open).toBeLessThan(closed);
    });

    it('reduces default max height when keyboard is open (web)', () => {
        const closed = computeAgentInputDefaultMaxHeight({ platform: 'web', screenHeight: 900, keyboardHeight: 0 });
        const open = computeAgentInputDefaultMaxHeight({ platform: 'web', screenHeight: 900, keyboardHeight: 400 });
        expect(open).toBeLessThan(closed);
    });

    it('caps new-session wizard composer panels to a percentage of the viewport', () => {
        expect(computeNewSessionComposerPanelMaxHeight({
            mode: 'wizard',
            availablePanelHeight: 900,
            viewportHeight: 800,
        })).toBe(320);
    });

    it('keeps new-session simple composer panels bounded by the available modal panel height', () => {
        expect(computeNewSessionComposerPanelMaxHeight({
            mode: 'simple',
            availablePanelHeight: 420,
            viewportHeight: 800,
        })).toBe(420);
    });

    it('keeps the caller input max height as a hard cap when layout metrics are available', () => {
        expect(computeMeasuredPanelInputMaxHeight({
            panelMaxHeight: 480,
            panelHeight: 220,
            inputContainerHeight: 60,
            fallbackMaxHeight: 200,
        })).toBe(200);
    });

    it('derives measured input caps without depending on the live input viewport height', () => {
        expect(computeMeasuredPanelInputMaxHeight({
            panelMaxHeight: 480,
            panelHeight: 220,
            inputContainerHeight: 60,
            fallbackMaxHeight: 360,
            fallbackMaxHeightMode: 'seed',
        })).toBe(320);
    });

    it('uses the explicit fixed chrome floor when a capped panel hides attachment and footer chrome', () => {
        expect(computeMeasuredPanelInputMaxHeight({
            panelMaxHeight: 300,
            panelHeight: 300,
            inputContainerHeight: 260,
            inputContainerChromeHeight: 8,
            minimumFixedChromeHeight: 164,
            fallbackMaxHeight: 360,
            fallbackMaxHeightMode: 'seed',
        })).toBe(128);
    });

    it('falls back to the heuristic max height when panel layout metrics are incomplete', () => {
        expect(computeMeasuredPanelInputMaxHeight({
            panelMaxHeight: 480,
            panelHeight: null,
            inputContainerHeight: 60,
            fallbackMaxHeight: 200,
        })).toBe(200);
    });

    it('does not clamp measured input height above the measured panel maximum', () => {
        expect(computeMeasuredPanelInputMaxHeight({
            panelMaxHeight: 80,
            panelHeight: 220,
            inputContainerHeight: 60,
            fallbackMaxHeight: 200,
        })).toBeLessThanOrEqual(80);
    });

    it('does not clamp the native variable section above the remaining panel height', () => {
        expect(computeAgentInputKeyboardOpenVariableSectionMaxHeight({
            panelMaxHeight: 80,
            footerHeight: 24,
        })).toBeLessThanOrEqual(56);
    });

    it.each([
        { platform: 'ios', screenHeight: 1, keyboardHeight: 0, expected: 120 },
        { platform: 'web', screenHeight: 1, keyboardHeight: 0, expected: 200 },
        { platform: 'ios', screenHeight: 9_999, keyboardHeight: 0, expected: 360 },
        { platform: 'web', screenHeight: 9_999, keyboardHeight: 0, expected: 900 },
        { platform: 'web', screenHeight: 600, keyboardHeight: -300, expected: 675 },
    ])(
        'clamps default max height for platform=$platform screen=$screenHeight keyboard=$keyboardHeight',
        ({ platform, screenHeight, keyboardHeight, expected }) => {
            expect(computeAgentInputDefaultMaxHeight({ platform, screenHeight, keyboardHeight })).toBe(expected);
        },
    );

});
