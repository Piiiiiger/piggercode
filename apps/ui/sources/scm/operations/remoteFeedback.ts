import { t } from '@/text';

export type RemoteTargetDisplay = {
    remote: string;
    branch: string | null;
};

export type RemoteOperationKind = 'fetch' | 'pull' | 'push';

export function formatRemoteTargetForDisplay(target: RemoteTargetDisplay, detachedHeadLabel: string): string {
    if (target.branch) {
        return `${target.remote}/${target.branch}`;
    }
    return `${target.remote} (${detachedHeadLabel})`;
}

export function buildRemoteConfirmBody(
    target: RemoteTargetDisplay,
    detachedHeadLabel: string,
    options?: { kind?: Exclude<RemoteOperationKind, 'fetch'> },
): string {
    const lines = [
        t('sourceControl.remote.remoteLine', { remote: target.remote }),
        t('sourceControl.remote.branchLine', { branch: target.branch || detachedHeadLabel }),
    ];

    if (options?.kind === 'pull') {
        lines.push(t('sourceControl.remote.fastForwardOnly'));
    }

    if (options?.kind === 'push') {
        lines.push(t('sourceControl.remote.pushEffect'));
    }

    return lines.join('\n');
}

export function buildRemoteConfirmDialog(input: {
    kind: Exclude<RemoteOperationKind, 'fetch'>;
    target: RemoteTargetDisplay;
    detachedHeadLabel: string;
}): {
    title: string;
    body: string;
    confirmText: string;
    cancelText: string;
} {
    const { kind, target, detachedHeadLabel } = input;
    return {
        title: t(kind === 'pull' ? 'sourceControl.remote.pullTitle' : 'sourceControl.remote.pushTitle'),
        body: buildRemoteConfirmBody(target, detachedHeadLabel, { kind }),
        confirmText: t(kind === 'pull' ? 'files.sourceControlOperations.actions.pull' : 'files.sourceControlOperations.actions.push'),
        cancelText: t('common.cancel'),
    };
}

export function buildNonFastForwardFetchPromptDialog(input: {
    target: RemoteTargetDisplay;
    detachedHeadLabel: string;
}): {
    title: string;
    body: string;
    confirmText: string;
    cancelText: string;
} {
    const displayTarget = formatRemoteTargetForDisplay(input.target, input.detachedHeadLabel);
    return {
        title: t('sourceControl.remote.newerTitle'),
        body: t('sourceControl.remote.newerBody', { target: displayTarget }),
        confirmText: t('files.sourceControlOperations.actions.fetch'),
        cancelText: t('sourceControl.remote.notNow'),
    };
}

export function buildRemoteOperationBusyLabel(
    kind: RemoteOperationKind,
    target: RemoteTargetDisplay,
    detachedHeadLabel: string
): string {
    const displayTarget = formatRemoteTargetForDisplay(target, detachedHeadLabel);
    switch (kind) {
        case 'fetch':
            return t('sourceControl.remote.fetching', { target: displayTarget });
        case 'pull':
            return t('sourceControl.remote.pulling', { target: displayTarget });
        case 'push':
            return t('sourceControl.remote.pushing', { target: displayTarget });
    }
}

function remoteOperationDoneLabel(kind: RemoteOperationKind, target: string): string {
    switch (kind) {
        case 'fetch':
            return t('sourceControl.remote.fetched', { target });
        case 'pull':
            return t('sourceControl.remote.pulled', { target });
        case 'push':
            return t('sourceControl.remote.pushed', { target });
    }
}

function summarizeStdout(stdout: string): string | null {
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    const firstLine = trimmed.split('\n').map((line) => line.trim()).find((line) => line.length > 0);
    return firstLine ?? null;
}

export function buildRemoteOperationSuccessDetail(
    kind: RemoteOperationKind,
    target: RemoteTargetDisplay,
    stdout: string,
    detachedHeadLabel: string
): string {
    const displayTarget = formatRemoteTargetForDisplay(target, detachedHeadLabel);
    const base = remoteOperationDoneLabel(kind, displayTarget);
    const summary = summarizeStdout(stdout);
    return summary ? `${base} • ${summary}` : base;
}
