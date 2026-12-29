import { describe, expect, it } from 'vitest';

import { parseSessionFileDeepLinkAnchor } from './sessionFileDeepLink';

describe('sessionFileDeepLink', () => {
    it('parses a fileLine anchor', () => {
        const parsed = parseSessionFileDeepLinkAnchor({
            source: 'file',
            anchor: 'fileLine',
            startLine: '12',
            lineHash: 'lh1:1234567890abcdef',
        });
        expect(parsed).toEqual({ source: 'file', anchor: { kind: 'fileLine', startLine: 12, lineHash: 'lh1:1234567890abcdef' } });
    });

    it('parses a diffLine anchor', () => {
        const parsed = parseSessionFileDeepLinkAnchor({
            source: 'diff',
            anchor: 'diffLine',
            startLine: '10',
            side: 'after',
            oldLine: '3',
            newLine: '4',
            lineHash: 'lh1:abcdef1234567890',
        });
        expect(parsed).toEqual({
            source: 'diff',
            anchor: { kind: 'diffLine', startLine: 10, side: 'after', oldLine: 3, newLine: 4, lineHash: 'lh1:abcdef1234567890' },
        });
    });

    it('parses a normalized line anchor', () => {
        const parsed = parseSessionFileDeepLinkAnchor({
            source: 'file',
            anchor: 'line',
            line: '12',
            lineHash: 'lh1:1234567890abcdef',
        });
        expect(parsed).toEqual({ source: 'file', anchor: { kind: 'line', filePath: '', line: 12, lineHash: 'lh1:1234567890abcdef' } });
    });

    it('parses a normalized range anchor', () => {
        const parsed = parseSessionFileDeepLinkAnchor({
            source: 'diff',
            anchor: 'range',
            startLine: '10',
            endLine: '12',
            side: 'after',
            startLineHash: 'lh1:abcdef1234567890',
            endLineHash: 'lh1:0123456789abcdef',
        });
        expect(parsed).toEqual({
            source: 'diff',
            anchor: {
                kind: 'range',
                filePath: '',
                startLine: 10,
                endLine: 12,
                side: 'after',
                startLineHash: 'lh1:abcdef1234567890',
                endLineHash: 'lh1:0123456789abcdef',
            },
        });
    });
});
