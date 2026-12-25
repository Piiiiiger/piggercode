import { t } from '@/text';
import { failureReasonText } from '@/utils/errors/describeFailure';

import type { LazyDirectoryTreeLoadResult } from './lazyDirectoryTreeTypes';

/** A folder that was not listed, as a tree shows it: why, or that it could not be loaded. */
export function toLazyDirectoryLoadFailure(refusal: Readonly<{ ok: false; error: string }>): Extract<LazyDirectoryTreeLoadResult, { ok: false }> {
    return { ok: false, error: failureReasonText(refusal) || t('files.repositoryFolderLoadFailed') };
}
