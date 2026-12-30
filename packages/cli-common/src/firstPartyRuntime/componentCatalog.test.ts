import { describe, expect, it } from 'vitest';
import { getFirstPartyComponentCatalogEntry, resolveFirstPartyComponentPublicReleaseVariant } from './componentCatalog.js';

describe('optional CLI components', () => {
  it('share CLI releases without exposing shims', () => {
    const componentId = 'happier-difftastic';
    expect(getFirstPartyComponentCatalogEntry(componentId).releaseProductName).toBe(componentId);
    for (const channel of ['stable', 'preview', 'publicdev'] as const) {
      expect(resolveFirstPartyComponentPublicReleaseVariant({ componentId, channel }).installShims).toEqual([]);
    }
  });
});
