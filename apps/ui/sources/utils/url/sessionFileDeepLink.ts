import type { ReviewCommentAnchor, ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { isLineContentHash } from '@/utils/text/lineContentHash';

type ExpoLocalSearchParams = Record<string, string | string[] | undefined>;

function firstString(value: string | string[] | undefined): string | null {
    if (typeof value === 'string') return value;
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
    return null;
}

function parseOptionalInt(value: string | null): number | null {
    if (!value) return null;
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? n : null;
}

function parseOptionalSide(value: string | null): 'before' | 'after' | undefined {
    if (value === 'before' || value === 'after') return value;
    return undefined;
}

export function parseSessionFileDeepLinkAnchor(params: ExpoLocalSearchParams): {
    source: ReviewCommentSource;
    anchor: ReviewCommentAnchor;
} | null {
    const sourceRaw = firstString(params.source);
    const anchorKind = firstString(params.anchor);
    const startLine = parseOptionalInt(firstString(params.startLine));
    if (!sourceRaw || (sourceRaw !== 'file' && sourceRaw !== 'diff')) return null;
    if (!anchorKind) return null;

    const source: ReviewCommentSource = sourceRaw;
    const lineHashRaw = firstString(params.lineHash);
    const lineHash = isLineContentHash(lineHashRaw) ? lineHashRaw : undefined;

    if (anchorKind === 'fileLine') {
        if (!startLine || startLine <= 0) return null;
        return { source, anchor: { kind: 'fileLine', startLine, lineHash } };
    }

    if (anchorKind === 'diffLine') {
        if (!startLine || startLine <= 0) return null;
        const sideRaw = parseOptionalSide(firstString(params.side));
        if (!sideRaw) return null;
        const oldLine = parseOptionalInt(firstString(params.oldLine));
        const newLine = parseOptionalInt(firstString(params.newLine));
        return {
            source,
            anchor: {
                kind: 'diffLine',
                startLine,
                side: sideRaw,
                oldLine,
                newLine,
                lineHash,
            },
        };
    }

    if (anchorKind === 'line') {
        const line = parseOptionalInt(firstString(params.line)) ?? startLine;
        if (!line || line <= 0) return null;
        return {
            source,
            anchor: {
                kind: 'line',
                filePath: '',
                line,
                side: parseOptionalSide(firstString(params.side)),
                lineHash,
            },
        };
    }

    if (anchorKind === 'range') {
        if (!startLine || startLine <= 0) return null;
        const endLine = parseOptionalInt(firstString(params.endLine));
        if (!endLine || endLine < startLine) return null;
        const startLineHashRaw = firstString(params.startLineHash);
        const endLineHashRaw = firstString(params.endLineHash);
        const selectedTextHashRaw = firstString(params.selectedTextHash);
        const startLineHash = isLineContentHash(startLineHashRaw) ? startLineHashRaw : undefined;
        const endLineHash = isLineContentHash(endLineHashRaw) ? endLineHashRaw : undefined;
        const selectedTextHash = isLineContentHash(selectedTextHashRaw) ? selectedTextHashRaw : undefined;
        return {
            source,
            anchor: {
                kind: 'range',
                filePath: '',
                startLine,
                endLine,
                side: parseOptionalSide(firstString(params.side)),
                startLineHash,
                endLineHash,
                selectedTextHash,
            },
        };
    }

    return null;
}
