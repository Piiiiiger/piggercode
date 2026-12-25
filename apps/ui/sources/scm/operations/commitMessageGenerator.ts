import { sessionEphemeralTaskRun } from '@/sync/ops/sessionEphemeralTasks';
import { t } from '@/text';
import { describeFailure } from '@/utils/errors/describeFailure';

export type ScmCommitMessageGeneratorResult =
    | { ok: true; message: string }
    | { ok: false; error: string };

export async function generateScmCommitMessage(params: Readonly<{
    sessionId: string;
    backendId: string;
    instructions?: string;
    scopePaths?: ReadonlyArray<string>;
}>): Promise<ScmCommitMessageGeneratorResult> {
    const backendId = typeof params.backendId === 'string' ? params.backendId.trim() : '';
    if (!backendId) {
        return { ok: false, error: t('files.commitMessageEditor.generateFailed') };
    }

    const include = (params.scopePaths ?? [])
        .map((v) => (typeof v === 'string' ? v.trim() : ''))
        .filter((v) => v.length > 0);

    const res = await sessionEphemeralTaskRun(
        params.sessionId,
        {
            kind: 'scm.commit_message',
            sessionId: params.sessionId,
            input: {
                backendId,
                ...(typeof params.instructions === 'string' && params.instructions.trim().length > 0
                    ? { instructions: params.instructions.trim() }
                    : {}),
                scope: { kind: 'paths', include },
            },
            // Hard-safety: commit generation must not be tool-capable by default.
            permissionMode: 'no_tools',
        },
    );

    if (!res.ok) {
        return { ok: false, error: describeFailure(t('files.commitMessageEditor.generateFailed'), res.error) };
    }

    const result: any = (res as any).result ?? null;
    const message = result && typeof result === 'object' ? (result as any).message : null;
    const normalized = typeof message === 'string' ? message.trim() : '';
    if (!normalized) {
        return { ok: false, error: t('files.commitMessageEditor.generateFailed') };
    }

    return { ok: true, message: normalized };
}
