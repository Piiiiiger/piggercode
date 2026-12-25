import { normalizeClaudeAgentSdkProviderTaskId } from '@piggercode/protocol';

import { readClaudeTaskLifecycleEnvelope } from '../taskNotifications/claudeTaskLifecycleEnvelope';
import { resolveClaudeProviderTaskAdmission } from './claudeProviderTaskClassification';

export type ClaudeProviderTaskIdentity = Readonly<{ sessionId: string; taskId: string }>;
export type ClaudeProviderTaskActivity =
    | (ClaudeProviderTaskIdentity & Readonly<{
        type: 'started';
        /** The row names a task without proving that it runs in the background. */
        admission?: 'known-only';
        /** A detached resume: the only start that wakes a task which had already ended. */
        resumed?: true;
        /** The task (an Agent) that owns this one, from the typed SDK row. */
        parentTaskId?: string;
    }>)
    | (ClaudeProviderTaskIdentity & Readonly<{ type: 'progress' }>)
    | (ClaudeProviderTaskIdentity & Readonly<{
        type: 'terminal';
        terminalStatus: 'completed' | 'failed' | 'stopped';
    }>);
export type ClaudeProviderTaskInterruptTargetEvidence = Readonly<{
    type: 'active' | 'terminal';
    taskId: string;
}>;
export type ClaudeProviderTaskEventFacts = Readonly<{
    activity: ClaudeProviderTaskActivity | null;
    interruptTarget: ClaudeProviderTaskInterruptTargetEvidence | null;
}>;

const NO_TASK_FACTS: ClaudeProviderTaskEventFacts = { activity: null, interruptTarget: null };

function record(value: unknown): Readonly<Record<string, unknown>> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>>
        : null;
}

function normalizedString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function exactTerminalStatus(value: unknown): 'completed' | 'failed' | 'stopped' | null {
    return value === 'completed' || value === 'failed' || value === 'stopped' ? value : null;
}

/** A child agent's launch, resume or outcome, as a conversation row carries it. */
function readNativeTaskEnvelope(row: Readonly<Record<string, unknown>>): ClaudeProviderTaskEventFacts {
    const envelope = readClaudeTaskLifecycleEnvelope(row);
    if (!envelope?.taskId) return NO_TASK_FACTS;
    const { taskId } = envelope;
    const identity = envelope.sourceSessionId ? { sessionId: envelope.sourceSessionId, taskId } : null;
    if (envelope.subtype === 'async-launch') {
        return {
            activity: identity ? { type: 'started', ...identity } : null,
            interruptTarget: { type: 'active', taskId },
        };
    }
    if (!identity) return NO_TASK_FACTS;
    if (envelope.subtype === 'agent-resume') {
        return { activity: { type: 'started', resumed: true, ...identity }, interruptTarget: null };
    }
    const outcome = envelope.subtype === 'task_notification' ? envelope.status : 'cancelled';
    const terminalStatus = outcome === 'complete' ? 'completed'
        : outcome === 'failed' ? 'failed'
            : outcome === 'cancelled' ? 'stopped' : null;
    return terminalStatus
        ? { activity: { type: 'terminal', terminalStatus, ...identity }, interruptTarget: { type: 'terminal', taskId } }
        : NO_TASK_FACTS;
}

/**
 * Reads typed Claude SDK lifecycle events and canonical native task envelopes.
 * Ordinary transcript prose and unmarked notification text carry no lifecycle authority.
 */
export function normalizeClaudeProviderTaskEvent(value: unknown): ClaudeProviderTaskEventFacts {
    const row = record(value);
    if (!row) return NO_TASK_FACTS;
    if (row.type !== 'system') return readNativeTaskEnvelope(row);
    const sessionId = normalizedString(row.session_id);
    const taskId = normalizeClaudeAgentSdkProviderTaskId(row.task_id);
    if (!taskId) return NO_TASK_FACTS;
    const interruptTarget = row.subtype === 'task_started' || row.subtype === 'task_progress'
        ? { type: 'active' as const, taskId }
        : row.subtype === 'task_notification' || row.subtype === 'task_updated'
            ? { type: 'terminal' as const, taskId }
            : null;
    if (!sessionId) return { activity: null, interruptTarget };

    if (row.subtype === 'task_started') {
        const admission = resolveClaudeProviderTaskAdmission(
            normalizedString(row.task_type ?? row.taskType),
            row.is_backgrounded === true,
        );
        const parentTaskId = normalizeClaudeAgentSdkProviderTaskId(row.parent_task_id);
        return {
            activity: {
                type: 'started',
                sessionId,
                taskId,
                ...(admission === 'known-only' ? { admission } : {}),
                ...(parentTaskId ? { parentTaskId } : {}),
            },
            interruptTarget,
        };
    }
    if (row.subtype === 'task_progress') {
        return { activity: { type: 'progress', sessionId, taskId }, interruptTarget };
    }
    const notificationStatus = exactTerminalStatus(row.status);
    if (row.subtype === 'task_notification' && notificationStatus) {
        return {
            activity: { type: 'terminal', terminalStatus: notificationStatus, sessionId, taskId },
            interruptTarget,
        };
    }
    const taskUpdatedStatus = record(row.patch)?.status;
    if (
        row.subtype === 'task_updated'
        && (
            taskUpdatedStatus === 'completed'
            || taskUpdatedStatus === 'failed'
            || taskUpdatedStatus === 'killed'
        )
    ) {
        return {
            activity: {
                type: 'terminal',
                terminalStatus: taskUpdatedStatus === 'killed' ? 'stopped' : taskUpdatedStatus,
                sessionId,
                taskId,
            },
            interruptTarget,
        };
    }
    return NO_TASK_FACTS;
}

function keyOf(identity: ClaudeProviderTaskIdentity): string {
    return JSON.stringify([identity.sessionId, identity.taskId]);
}

/** Which background tasks of one runtime still run; its turn stays open for as long as any does. */
export function createClaudeProviderActivityLedger() {
    type ProviderTaskRecord = Readonly<{
        identity: ClaudeProviderTaskIdentity;
        /** An ended record stays, so that a launch row which arrives late cannot revive the task. */
        phase: 'active' | 'ended';
        /**
         * Claude reports an Agent `completed` each time it stops, including when it stops to
         * wait on background children it still owns; it wakes when they settle. Only the
         * Agent's own typed progress may then reactivate it, so an Agent that never wakes
         * cannot hold the count open.
         */
        awaitingChildren?: true;
        parentTaskId?: string;
    }>;
    const tasks = new Map<string, ProviderTaskRecord>();
    /**
     * Every Claude session id this ledger has been told it owns.
     *
     * A LINEAGE, not a single current id: the ledger outlives every provider session id it
     * passes through — resume, `init`, and each compact boundary mint a new one. Pinning a single
     * "current" id would make a live task foreign to its own ledger the moment the session
     * compacted.
     *
     * Empty means ownership was never declared, and an undeclared owner cannot call anything
     * foreign — so admission is unchanged for callers that never note an id.
     */
    const ownedSessionIds = new Set<string>();

    const isForeignSession = (sessionId: string): boolean => (
        ownedSessionIds.size > 0 && !ownedSessionIds.has(sessionId)
    );

    /** A child still owns live work while active or while it waits on its own children. */
    const hasActiveChild = (identity: ClaudeProviderTaskIdentity): boolean => {
        for (const entry of tasks.values()) {
            if (
                entry.parentTaskId === identity.taskId
                && entry.identity.sessionId === identity.sessionId
                && (entry.phase === 'active' || entry.awaitingChildren === true)
            ) return true;
        }
        return false;
    };

    return {
        /**
         * Declare one Claude session id this ledger speaks for. Called wherever the runtime learns
         * or re-learns its provider session identity, so ownership follows the session rather than
         * being guessed from traffic.
         */
        noteOwnedSessionId(sessionId: string): void {
            const normalized = normalizedString(sessionId);
            if (normalized) ownedSessionIds.add(normalized);
        },
        /** The same predicate the admission gate applies, for callers that act on a foreign row. */
        isOwnedSessionId: (sessionId: string): boolean => !isForeignSession(sessionId),
        apply(activity: ClaudeProviderTaskActivity): boolean {
            // Identity gate: another session's typed lifecycle row must not raise THIS session's
            // active count, because that count holds this session's turn open.
            if (isForeignSession(activity.sessionId)) return false;
            const identity = { sessionId: activity.sessionId, taskId: activity.taskId };
            const key = keyOf(identity);
            const current = tasks.get(key);
            if (activity.type === 'terminal') {
                if (current?.phase === 'active') {
                    // Only a completed stop can be interim; a failed or stopped Agent never wakes.
                    const awaitsChildren = activity.terminalStatus === 'completed' && hasActiveChild(identity);
                    tasks.set(key, { ...current, phase: 'ended', ...(awaitsChildren ? { awaitingChildren: true as const } : {}) });
                    return true;
                }
                if (current?.awaitingChildren === true && activity.terminalStatus !== 'completed') {
                    // A later stop/failure is final even when the Agent was already waiting.
                    // Duplicate completed rows still describe the same interim stop.
                    const { awaitingChildren: _settled, ...ended } = current;
                    tasks.set(key, ended);
                    return true;
                }
                if (!current) tasks.set(key, { identity, phase: 'ended' });
                return false;
            }
            if (activity.type === 'progress') {
                if (current?.awaitingChildren !== true) return false;
                const { awaitingChildren: _woken, ...rest } = current;
                tasks.set(key, { ...rest, phase: 'active' });
                return true;
            }
            if (activity.admission === 'known-only') return false;
            if (!current) {
                tasks.set(key, { identity, phase: 'active', ...(activity.parentTaskId ? { parentTaskId: activity.parentTaskId } : {}) });
                return true;
            }
            if (current.phase === 'active') {
                // The launch and the typed row of one task race; only the typed row names its owner.
                if (!current.parentTaskId && activity.parentTaskId) tasks.set(key, { ...current, parentTaskId: activity.parentTaskId });
                return false;
            }
            if (activity.resumed !== true) return false;
            const { awaitingChildren: _resumed, ...rest } = current;
            tasks.set(key, { ...rest, phase: 'active' });
            return true;
        },
        /** The tasks that still run, in the order they were first seen. */
        getActiveProviderTasks: (): ClaudeProviderTaskIdentity[] => [...tasks.values()]
            .filter((entry) => entry.phase === 'active')
            .map((entry) => entry.identity),
        hasActiveProviderTasks: (): boolean => {
            for (const entry of tasks.values()) {
                if (entry.phase === 'active') return true;
            }
            return false;
        },
    };
}
