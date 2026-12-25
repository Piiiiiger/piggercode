import { t } from '@/text';
import { describeFailure } from '@/utils/errors/describeFailure';

function readSystemTaskStartErrorMessage(error: unknown): string | null {
    if (typeof error === 'string') {
        const trimmed = error.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    if (error instanceof Error) {
        const trimmed = error.message.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    return null;
}

export function isSystemTaskBridgeUnavailableError(error: unknown): boolean {
    const message = readSystemTaskStartErrorMessage(error)?.toLowerCase();
    if (!message) {
        return false;
    }
    return (
        message === 'system_tasks_unavailable'
        || message === 'system task bridge unavailable'
        || message === 'system tasks are not available in this build yet.'
    );
}

/** Why a task on this computer did not start. */
export function describeSystemTaskStartFailure(error: unknown): string {
    return isSystemTaskBridgeUnavailableError(error)
        ? t('settings.systemTaskBridgeUnavailable')
        : describeFailure(t('settings.systemTaskStartFailed'), error);
}

/** Why a task on this computer ended without doing what it was for. `error` is the one of its result. */
export function describeSystemTaskFailure(error: unknown): string {
    return describeFailure(t('settings.systemTaskFailed'), error);
}
