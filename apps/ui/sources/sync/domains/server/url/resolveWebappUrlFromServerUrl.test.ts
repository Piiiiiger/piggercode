import { describe, expect, it } from 'vitest';

import { resolveWebappUrlFromServerUrl } from './resolveWebappUrlFromServerUrl';

describe('resolveWebappUrlFromServerUrl', () => {
    it('finds the web pages at the relay itself', () => {
        expect(resolveWebappUrlFromServerUrl('https://stack.example.test/api'))
            .toBe('https://stack.example.test');
    });
});
