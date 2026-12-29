import type { ScmFileStatus } from '@/scm/scmStatusFiles';

export type ChangedFilesReviewRow =
    | Readonly<{ kind: 'section'; key: string; title: string }>
    | Readonly<{
        kind: 'file';
        key: string;
        sectionKey: string;
        indexInSection: number;
        fileIndex: number;
        file: ScmFileStatus;
        collapsed?: boolean;
    }>;
