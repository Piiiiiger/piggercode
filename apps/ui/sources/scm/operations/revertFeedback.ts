import { t } from '@/text';

export function shortSha(sha: string): string {
    if (!sha) return sha;
    return sha.length > 8 ? sha.slice(0, 8) : sha;
}

export function buildRevertConfirmBody(input: {
    commit: string;
    branch: string | null;
    detached: boolean;
    detachedLabel: string;
}): string {
    const targetLabel = input.detached
        ? input.detachedLabel
        : input.branch
            ? t('sourceControl.revert.branch', { branch: input.branch })
            : input.detachedLabel;
    const commitLabel = shortSha(input.commit);
    return t('sourceControl.revert.body', { commit: commitLabel, target: targetLabel });
}
