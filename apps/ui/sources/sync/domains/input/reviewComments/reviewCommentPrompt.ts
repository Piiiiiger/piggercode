import type { ReviewCommentAnchor, ReviewCommentDraft, ReviewCommentSnapshot } from './reviewCommentTypes';

function firstLine(anchor: ReviewCommentAnchor): number | null {
    if (anchor.kind === 'line') return anchor.line;
    if (anchor.kind === 'diffLine') return anchor.side === 'after' ? anchor.newLine : anchor.oldLine;
    return anchor.startLine;
}

function formatAnchor(anchor: ReviewCommentAnchor): string {
    const side = anchor.kind !== 'fileLine' && anchor.side ? `${anchor.side} ` : '';
    const end = anchor.kind === 'range' ? `-L${anchor.endLine}` : '';
    return `${side}L${firstLine(anchor) ?? '?'}${end}`;
}

function formatSnapshot(snapshot: ReviewCommentSnapshot): string[] {
    const lines = [...snapshot.beforeContext, ...snapshot.selectedLines, ...snapshot.afterContext];
    return lines.length > 0 ? ['   - snippet:', ...lines.map((line) => `     ${line}`)] : [];
}

/** The comments as one text for the agent. It ends without a line break, which could send it. */
export function buildReviewCommentsText(comments: readonly ReviewCommentDraft[]): string {
    const ordered = [...comments].sort((a, b) =>
        a.filePath.localeCompare(b.filePath)
        || (firstLine(a.anchor) ?? 0) - (firstLine(b.anchor) ?? 0)
        || a.createdAt - b.createdAt);
    const blocks = ordered.map((comment, index) => [
        `${index + 1}) ${comment.filePath} (${formatAnchor(comment.anchor)})`,
        ...formatSnapshot(comment.snapshot),
        `   - comment: ${comment.body.split('\n').join('\n     ')}`,
    ].join('\n'));
    return ['Review comments:', ...blocks].join('\n\n');
}
