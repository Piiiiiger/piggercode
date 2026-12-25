import type { ScmDiffArea } from '@piggercode/protocol';

import { scmDiffCache } from '@/scm/diffCache/scmDiffCacheSingleton';
import type { ScmDiffCache, ScmDiffLoadResult } from '@/scm/diffCache/scmDiffCache';

import type { ScmFileStatus } from '@/scm/scmStatusFiles';
import type { ScmFailure } from '@/scm/operations/scmFailure';
import { isBinaryContent, isKnownBinaryPath } from '@/scm/utils/filePresentation';
import { buildAddedFileUnifiedDiff } from '@/scm/diff/fallbackUnifiedDiff';
import { looksLikeUnifiedDiff } from '@/scm/diff/looksLikeUnifiedDiff';
import { extractUnifiedDiffForSingleFile } from '@/scm/diff/extractUnifiedDiffForSingleFile';
import type { ScmDiffCacheKey } from '@/scm/diffCache/scmDiffCache';

export type UnifiedDiffInput = Readonly<{
    cacheKey?: ScmDiffCacheKey | null;
    loadDiff: () => Promise<ScmFailure & Readonly<{ success: boolean; diff?: string }>>;
    diffArea: ScmDiffArea;
    path: string;
    file: Pick<ScmFileStatus, 'status' | 'hasIncludedDelta'> | null;
    diffCache?: ScmDiffCache | null;
    forceRefresh?: boolean;
    readFileForFallback: () => Promise<string | null>;
}>;

export async function fetchUnifiedDiffForPath(input: UnifiedDiffInput): Promise<ScmDiffLoadResult> {
    const cache = input.diffCache === undefined ? scmDiffCache : input.diffCache;
    if (cache && input.cacheKey && input.forceRefresh) {
        cache.invalidatePaths({ sessionId: input.cacheKey.sessionId, paths: new Set([input.path]) });
    }
    const response = cache && input.cacheKey
        ? await cache.getOrLoad(input.cacheKey, () => loadDiff(input))
        : await loadDiff(input);
    if (!response.success) return response;
    // A working-tree read cannot reconstruct the separately included content.
    if (response.diff || input.diffArea === 'included') return response;
    const file = input.file;
    const canReadAddedContent = file?.status === 'untracked'
        || (file?.status === 'added' && file.hasIncludedDelta === false);
    if (!canReadAddedContent || isKnownBinaryPath(input.path)) return response;
    // Fallback reads have caller-owned preview bounds. Never cache a bounded/unavailable
    // read as backend truth, or share it with a caller using a different read policy.
    const decoded = await input.readFileForFallback();
    return {
        success: true,
        diff: decoded !== null && !isBinaryContent(decoded)
            ? buildAddedFileUnifiedDiff({ filePath: input.path, newText: decoded })
            : '',
    };
}

async function loadDiff(input: UnifiedDiffInput): Promise<ScmDiffLoadResult> {
    const response = await input.loadDiff();
    if (!response.success) return { ...response, success: false };

    let resolvedDiff = response.diff ?? '';
    // Defensive: some SCM backends return a combined patch for multiple files even when a single file is requested.
    // Pierre (and other diff renderers) assume one file diff at a time.
    if (resolvedDiff.includes('diff --git ') && (resolvedDiff.match(/^diff --git /gm) ?? []).length > 1) {
        resolvedDiff = extractUnifiedDiffForSingleFile({ patch: resolvedDiff, path: input.path });
    }
    if (resolvedDiff && !looksLikeUnifiedDiff(resolvedDiff)) {
        // SCM backends sometimes return a non-unified placeholder for binary files.
        // Treat it as "no diff" so the UI renders a stable fallback state.
        resolvedDiff = '';
    }

    return { success: true, diff: resolvedDiff };
}
