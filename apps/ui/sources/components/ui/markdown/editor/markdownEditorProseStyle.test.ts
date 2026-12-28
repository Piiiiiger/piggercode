import { describe, expect, it } from 'vitest';

import { buildMarkdownProseCss } from './markdownEditorProseStyle';

const colors = {
    text: '#111',
    secondaryText: '#666',
    link: '#06c',
    inlineCodeBackground: '#ddd',
    codeBlockBackground: '#fff',
    divider: '#ccc',
} as const;

function rule(css: string, selector: string): string {
    return css.split('\n').find((line) => line.startsWith(`${selector} {`)) ?? '';
}

describe('buildMarkdownProseCss', () => {
    it('sets words in the weight and the sizes the given font has, and leaves code as it is', () => {
        const css = buildMarkdownProseCss('.p', {
            fonts: { body: 'Dots', heading: 'Dots', headingWeight: '400', mono: 'Mono', fitSize: (px) => Math.round(px / 12) * 12 },
            colors,
        });

        expect(rule(css, '.p')).toContain('font-family: Dots; font-size: 12px;');
        expect(rule(css, '.p h1')).toContain('font-size: 24px;');
        expect(rule(css, '.p strong')).toBe('.p strong { font-family: Dots; font-weight: 400; }');
        expect(rule(css, '.p code')).toContain('font-family: Mono; font-size: 14.08px;');
    });
});
