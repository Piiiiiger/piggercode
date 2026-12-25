import { describe, expect, it, vi } from 'vitest';
import {
    createClaudeProviderActivityLedger,
    normalizeClaudeProviderTaskEvent,
} from './createClaudeProviderActivityLedger';

type Ledger = ReturnType<typeof createClaudeProviderActivityLedger>;

const readActivity = (value: unknown) => normalizeClaudeProviderTaskEvent(value).activity;

/** Applies typed Claude SDK system rows from session `s1` to the ledger. */
function sdkRowApplier(ledger: Ledger) {
    return (row: Record<string, unknown>) => {
        const activity = readActivity({ type: 'system', session_id: 's1', ...row });
        if (activity) ledger.apply(activity);
    };
}

const activeTaskIds = (ledger: Ledger) => ledger.getActiveProviderTasks().map((task) => task.taskId);

describe('Claude provider task events', () => {
    it('keeps strict activity admission separate from operational interrupt targets', () => {
        expect(normalizeClaudeProviderTaskEvent({
            type: 'user',
            toolUseResult: { status: 'async_launched', agentId: ' async-agent ' },
        })).toEqual({
            activity: null,
            interruptTarget: { type: 'active', taskId: 'async-agent' },
        });
        expect(normalizeClaudeProviderTaskEvent({
            type: 'system',
            subtype: 'task_started',
            task_id: ' task-without-session ',
        })).toEqual({
            activity: null,
            interruptTarget: { type: 'active', taskId: 'task-without-session' },
        });
        expect(normalizeClaudeProviderTaskEvent({
            type: 'system',
            subtype: 'task_notification',
            task_id: ' task-without-session ',
            status: 'completed',
        })).toEqual({
            activity: null,
            interruptTarget: { type: 'terminal', taskId: 'task-without-session' },
        });
    });

    it('admits a native launch and an exact successful native asynchronous resume', () => {
        expect(readActivity({ type: 'user', sessionId: 's1',
            toolUseResult: { status: 'async_launched', agentId: 'launched' },
        })).toEqual({ type: 'started', sessionId: 's1', taskId: 'launched' });
        expect(readActivity({ type: 'user', sessionId: 's1',
            toolUseResult: { success: true, resumedAgentId: 'resumed' },
        })).toEqual({ type: 'started', resumed: true, sessionId: 's1', taskId: 'resumed' });
    });

    it('does not admit an errored async launch acknowledgement', () => {
        expect(readActivity({
            type: 'user', sessionId: 's1',
            toolUseResult: { status: 'async_launched', agentId: 'failed-launch' },
            message: { content: [{ type: 'tool_result', tool_use_id: 'launch', is_error: true }] },
        })).toBeNull();
    });

    it('retires only a resumed child explicitly reported stopped by native SendMessage', () => {
        const ledger = createClaudeProviderActivityLedger();
        ledger.noteOwnedSessionId('s1');
        ledger.apply({ type: 'started', sessionId: 's1', taskId: 'stopped-child' });
        ledger.apply({ type: 'terminal', sessionId: 's1', taskId: 'stopped-child', terminalStatus: 'failed' });
        ledger.apply({ type: 'started', resumed: true, sessionId: 's1', taskId: 'stopped-child' });
        ledger.apply({ type: 'started', sessionId: 's1', taskId: 'sibling' });
        expect(activeTaskIds(ledger)).toEqual(['stopped-child', 'sibling']);
        // Claude 2.1.296 native response, observed after a rejected tool/interrupted child.
        const response = { success: false, message: "Agent stopped-child was stopped by the user and won't be resumed. Treat its work as cancelled; only launch a new agent if the user explicitly asks." };
        const activity = readActivity({ type: 'user', sessionId: 's1', toolUseResult: response,
            message: { content: [{ type: 'tool_result', tool_use_id: 'send', content: JSON.stringify(response) }] } });
        expect(activity).toEqual({ type: 'terminal', sessionId: 's1', taskId: 'stopped-child', terminalStatus: 'stopped' });
        if (activity) ledger.apply(activity);
        expect(activeTaskIds(ledger)).toEqual(['sibling']);
    });

    it('does not infer child cancellation from arbitrary failed responses or copied text', () => {
        const message = "Agent stopped-child was stopped by the user and won't be resumed. Treat its work as cancelled; only launch a new agent if the user explicitly asks.";
        const toolResult = { content: [{ type: 'tool_result', tool_use_id: 'send', content: message }] };
        for (const row of [
            { type: 'user', sessionId: 's1', message: { content: message } },
            { type: 'user', sessionId: 's1', message: { content: message }, toolUseResult: { success: false, message } },
            { type: 'user', sessionId: 's1', message: toolResult, toolUseResult: { success: true, message } },
            { type: 'user', sessionId: 's1', message: toolResult, toolUseResult: { success: false, message: 'Delivery timed out' } },
        ]) {
            expect(readActivity(row)).toBeNull();
        }
    });

    it('ignores copied user XML and ordinary queued prompts while reading native notification provenance', () => {
        const content = '<task-notification><task-id>known</task-id><status>completed</status></task-notification>';
        const user = { type: 'user', sessionId: 's1', message: { content } };
        expect(readActivity(user)).toBeNull();
        const queued = { type: 'attachment', sessionId: 's1', attachment: { type: 'queued_command', prompt: content } };
        expect(readActivity(queued)).toBeNull();
        expect(readActivity({ type: 'queue-operation', operation: 'enqueue', sessionId: 's1', content })).toBeNull();
        expect(readActivity({ type: 'queue-operation', operation: 'remove', sessionId: 's1', content })).toBeNull();

        const completed = { type: 'terminal', sessionId: 's1', taskId: 'known', terminalStatus: 'completed' };
        expect(readActivity({ ...user, origin: { kind: 'task-notification' } })).toEqual(completed);
        expect(readActivity({ ...queued, attachment: { ...queued.attachment,
            commandMode: 'task-notification' } })).toEqual(completed);
    });

    it('does not take a delivered report for the end of the agent that sent it', () => {
        expect(normalizeClaudeProviderTaskEvent({
            type: 'user', sessionId: 's1',
            origin: { kind: 'peer', from: 'native-agent', senderTaskId: 'native-agent', handback: true },
            message: { content: '<agent-message agent_id="native-agent">report</agent-message>' },
        })).toEqual({ activity: null, interruptTarget: null });
    });

    it('accepts only exact typed lifecycle rows and aliases explicit Workflow', () => {
        expect(readActivity({
            type: 'system', subtype: 'task_started', session_id: ' s1 ', task_id: ' t1 ',
            task_type: 'local_workflow',
        })).toEqual({ type: 'started', sessionId: 's1', taskId: 't1' });
        expect(readActivity({
            type: 'system', subtype: 'task_progress', session_id: 's1', task_id: 't1',
        })).toEqual({ type: 'progress', sessionId: 's1', taskId: 't1' });
        for (const status of ['completed', 'failed', 'stopped']) {
            expect(readActivity({
                type: 'system', subtype: 'task_notification', session_id: 's1', task_id: 't1', status,
            })).toEqual({ type: 'terminal', terminalStatus: status, sessionId: 's1', taskId: 't1' });
        }
        for (const [status, terminalStatus] of [
            ['completed', 'completed'],
            ['failed', 'failed'],
            ['killed', 'stopped'],
        ] as const) {
            expect(readActivity({
                type: 'system', subtype: 'task_updated', session_id: 's1', task_id: 't1', patch: { status },
            })).toEqual({ type: 'terminal', terminalStatus, sessionId: 's1', taskId: 't1' });
        }
    });

    it('rejects inferred and broadened evidence', () => {
        expect(readActivity({ type: 'user', toolUseResult: { backgroundTaskId: 't1' } })).toBeNull();
        expect(readActivity({ type: 'queue-operation', content: '<task-notification />' })).toBeNull();
        expect(readActivity({
            type: 'system', subtype: 'task_notification', session_id: 's1', task_id: 't1', status: 'succeeded',
        })).toBeNull();
        for (const status of ['pending', 'running', 'stopped', 'cancelled', 'succeeded']) {
            expect(readActivity({
                type: 'system', subtype: 'task_updated', session_id: 's1', task_id: 't1', patch: { status },
            })).toBeNull();
        }
        expect(readActivity({
            type: 'system',
            subtype: 'task_updated',
            session_id: 's1',
            task_id: 't1',
            status: 'completed',
        })).toBeNull();
    });

    it('marks a typed start that does not prove background work, and admits the others', () => {
        for (const taskType of ['local_agent', 'remote_agent', 'subagent', undefined]) {
            expect(readActivity({
                type: 'system',
                subtype: 'task_started',
                session_id: 's1',
                task_id: 'agent-1',
                task_type: taskType,
            })).toEqual({
                type: 'started',
                sessionId: 's1',
                taskId: 'agent-1',
                admission: 'known-only',
            });
        }
        for (const taskType of ['local_bash', 'monitor', 'container_bash']) {
            expect(readActivity({
                type: 'system',
                subtype: 'task_started',
                session_id: 's1',
                task_id: 'task-1',
                task_type: taskType,
            })).toEqual({ type: 'started', sessionId: 's1', taskId: 'task-1' });
        }
    });
});

describe('createClaudeProviderActivityLedger', () => {
    it('counts an agent whose typed start proves nothing once its background launch is reported', () => {
        const ledger = createClaudeProviderActivityLedger();
        sdkRowApplier(ledger)({ subtype: 'task_started', task_id: 'agent-1', task_type: 'local_agent' });
        expect(ledger.hasActiveProviderTasks()).toBe(false);
        const launch = readActivity({ type: 'user', session_id: 's1',
            toolUseResult: { status: 'async_launched', agentId: 'agent-1' } });
        expect(launch && ledger.apply(launch)).toBe(true);
        expect(launch && ledger.apply(launch)).toBe(false);
        expect(activeTaskIds(ledger)).toEqual(['agent-1']);
    });

    it('never lets a foreign session raise this ledger\'s active provider-task count', () => {
        // `hasActiveProviderTasks()` holds THIS session's turn open, so another session's typed
        // lifecycle row must be inert here - not merely stored under a different key, where it
        // still counts.
        const ledger = createClaudeProviderActivityLedger();
        ledger.noteOwnedSessionId('claude-session-1');
        const started = (sessionId: string, taskId: string) => {
            const activity = readActivity({
                type: 'system', subtype: 'task_started', session_id: sessionId, task_id: taskId, task_type: 'local_bash',
            });
            if (!activity) throw new Error('expected typed started activity');
            return activity;
        };

        expect(ledger.apply(started('claude-session-2', 'bash-1'))).toBe(false);
        expect(ledger.isOwnedSessionId('claude-session-2')).toBe(false);
        expect(ledger.hasActiveProviderTasks()).toBe(false);
        expect(ledger.getActiveProviderTasks()).toEqual([]);

        expect(ledger.apply(started('claude-session-1', 'bash-2'))).toBe(true);
        expect(ledger.getActiveProviderTasks()).toEqual([{ sessionId: 'claude-session-1', taskId: 'bash-2' }]);
    });

    it('keeps every session id this runtime has owned admissible across a provider session change', () => {
        // The Claude session id moves within one session (resume, `init`, compact boundary),
        // and the ledger outlives every one of them. Ownership is therefore a lineage, not a single
        // current id - otherwise a compaction would make live tasks foreign to their own ledger.
        const ledger = createClaudeProviderActivityLedger();
        ledger.noteOwnedSessionId('claude-session-1');
        ledger.noteOwnedSessionId('claude-session-2');

        expect(ledger.apply({ type: 'started', sessionId: 'claude-session-1', taskId: 'pre-compact' })).toBe(true);
        expect(ledger.apply({ type: 'started', sessionId: 'claude-session-2', taskId: 'post-compact' })).toBe(true);
        expect(ledger.apply({ type: 'started', sessionId: 'claude-session-3', taskId: 'foreign' })).toBe(false);
        expect(activeTaskIds(ledger)).toEqual(['pre-compact', 'post-compact']);
    });

    it('keys membership by exact session/task tuple and removes only the exact sibling', () => {
        const ledger = createClaudeProviderActivityLedger();
        ledger.apply({ type: 'started', sessionId: 's1', taskId: 'same' });
        ledger.apply({ type: 'started', sessionId: 's2', taskId: 'same' });
        ledger.apply({ type: 'terminal', sessionId: 's1', taskId: 'same', terminalStatus: 'completed' });
        expect(ledger.getActiveProviderTasks()).toEqual([{ sessionId: 's2', taskId: 'same' }]);
    });

    it('never expires a task that stays silent', () => {
        vi.useFakeTimers();
        try {
            const ledger = createClaudeProviderActivityLedger();
            ledger.apply({ type: 'started', sessionId: 's1', taskId: 'workflow' });
            ledger.apply({ type: 'progress', sessionId: 's1', taskId: 'workflow' });
            vi.advanceTimersByTime(24 * 60 * 60 * 1_000);
            expect(activeTaskIds(ledger)).toEqual(['workflow']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps an agent that stopped with live background children resumable by its own progress', () => {
        // Row shapes observed from Claude Code 2.1.302 stream-json: an Agent that ends its turn
        // while its own backgrounded Bash runs reports `completed`, then wakes when the child settles.
        const ledger = createClaudeProviderActivityLedger();
        const apply = sdkRowApplier(ledger);
        apply({ subtype: 'task_started', task_id: 'agent-1', task_type: 'local_agent', is_backgrounded: true });
        apply({
            subtype: 'task_started',
            task_id: 'bash-1',
            task_type: 'local_bash',
            is_backgrounded: true,
            owned_by_subagent: true,
            parent_task_id: 'agent-1',
        });
        expect(activeTaskIds(ledger)).toEqual(['agent-1', 'bash-1']);

        apply({ subtype: 'task_updated', task_id: 'agent-1', patch: { status: 'completed' } });
        apply({ subtype: 'task_notification', task_id: 'agent-1', status: 'completed' });
        expect(activeTaskIds(ledger)).toEqual(['bash-1']);

        apply({ subtype: 'task_notification', task_id: 'bash-1', status: 'completed' });
        // An Agent that never wakes holds nothing open once its children settle.
        expect(ledger.hasActiveProviderTasks()).toBe(false);

        apply({ subtype: 'task_progress', task_id: 'agent-1' });
        expect(activeTaskIds(ledger)).toEqual(['agent-1']);

        apply({ subtype: 'task_notification', task_id: 'agent-1', status: 'completed' });
        expect(ledger.hasActiveProviderTasks()).toBe(false);
        apply({ subtype: 'task_progress', task_id: 'agent-1' });
        expect(ledger.hasActiveProviderTasks()).toBe(false);
    });

    it.each([
        ['failed', { subtype: 'task_notification', task_id: 'agent-1', status: 'failed' }],
        ['killed', { subtype: 'task_updated', task_id: 'agent-1', patch: { status: 'killed' } }],
    ])('does not let a %s Agent with live children wake on later progress', (_status, terminalRow) => {
        const start = () => {
            const ledger = createClaudeProviderActivityLedger();
            const apply = sdkRowApplier(ledger);
            apply({ subtype: 'task_started', task_id: 'agent-1', task_type: 'local_agent', is_backgrounded: true });
            apply({
                subtype: 'task_started', task_id: 'bash-1', task_type: 'local_bash',
                is_backgrounded: true, parent_task_id: 'agent-1',
            });
            return { ledger, apply };
        };
        const working = start();
        working.apply(terminalRow);
        working.apply({ subtype: 'task_progress', task_id: 'agent-1' });
        expect(activeTaskIds(working.ledger)).toEqual(['bash-1']);

        // The same when it had stopped to wait on that child before.
        const waiting = start();
        waiting.apply({ subtype: 'task_notification', task_id: 'agent-1', status: 'completed' });
        waiting.apply(terminalRow);
        waiting.apply({ subtype: 'task_notification', task_id: 'bash-1', status: 'completed' });
        waiting.apply({ subtype: 'task_progress', task_id: 'agent-1' });
        expect(waiting.ledger.hasActiveProviderTasks()).toBe(false);
    });

    it('keeps an agent resumable while a nested agent it owns still waits on or resumes its own work', () => {
        const createNested = () => {
            const ledger = createClaudeProviderActivityLedger();
            const apply = sdkRowApplier(ledger);
            apply({ subtype: 'task_started', task_id: 'agent-a', task_type: 'local_agent', is_backgrounded: true });
            apply({
                subtype: 'task_started',
                task_id: 'agent-b',
                task_type: 'local_agent',
                is_backgrounded: true,
                owned_by_subagent: true,
                parent_task_id: 'agent-a',
            });
            apply({
                subtype: 'task_started',
                task_id: 'bash-b',
                task_type: 'local_bash',
                is_backgrounded: true,
                owned_by_subagent: true,
                parent_task_id: 'agent-b',
            });
            return { ledger, apply };
        };
        const stop = (apply: (row: Record<string, unknown>) => void, taskId: string) => {
            apply({ subtype: 'task_updated', task_id: taskId, patch: { status: 'completed' } });
            apply({ subtype: 'task_notification', task_id: taskId, status: 'completed' });
        };

        // A stops while B is itself stopped, waiting on its own shell.
        const waiting = createNested();
        stop(waiting.apply, 'agent-b');
        stop(waiting.apply, 'agent-a');
        waiting.apply({ subtype: 'task_notification', task_id: 'bash-b', status: 'completed' });
        waiting.apply({ subtype: 'task_progress', task_id: 'agent-b' });
        stop(waiting.apply, 'agent-b');
        waiting.apply({ subtype: 'task_progress', task_id: 'agent-a' });
        expect(activeTaskIds(waiting.ledger)).toEqual(['agent-a']);

        // A stops after B has woken from its own wait and is working again.
        const resumed = createNested();
        stop(resumed.apply, 'agent-b');
        resumed.apply({ subtype: 'task_notification', task_id: 'bash-b', status: 'completed' });
        resumed.apply({ subtype: 'task_progress', task_id: 'agent-b' });
        stop(resumed.apply, 'agent-a');
        stop(resumed.apply, 'agent-b');
        resumed.apply({ subtype: 'task_progress', task_id: 'agent-a' });
        expect(activeTaskIds(resumed.ledger)).toEqual(['agent-a']);
    });

    it('keeps the parent link when the typed child start follows an earlier launch report', () => {
        const ledger = createClaudeProviderActivityLedger();
        const apply = sdkRowApplier(ledger);
        apply({ subtype: 'task_started', task_id: 'agent-a', task_type: 'local_agent', is_backgrounded: true });
        ledger.apply({ type: 'started', sessionId: 's1', taskId: 'agent-b' });
        apply({
            subtype: 'task_started',
            task_id: 'agent-b',
            task_type: 'local_agent',
            is_backgrounded: true,
            owned_by_subagent: true,
            parent_task_id: 'agent-a',
        });

        apply({ subtype: 'task_notification', task_id: 'agent-a', status: 'completed' });
        apply({ subtype: 'task_notification', task_id: 'agent-b', status: 'completed' });
        apply({ subtype: 'task_progress', task_id: 'agent-a' });
        expect(activeTaskIds(ledger)).toEqual(['agent-a']);
    });

    it('does not let progress admit an unknown task', () => {
        const ledger = createClaudeProviderActivityLedger();
        expect(ledger.apply({ type: 'progress', sessionId: 's1', taskId: 'unknown' })).toBe(false);
        expect(ledger.hasActiveProviderTasks()).toBe(false);
    });

    it('lets only a resume wake a task whose end is known, whether or not its start was seen', () => {
        for (const startSeen of [true, false]) {
            const ledger = createClaudeProviderActivityLedger();
            if (startSeen) ledger.apply({ type: 'started', sessionId: 's1', taskId: 'agent-1' });
            ledger.apply({ type: 'terminal', sessionId: 's1', taskId: 'agent-1', terminalStatus: 'completed' });

            expect(ledger.apply({ type: 'started', sessionId: 's1', taskId: 'agent-1' })).toBe(false);
            expect(ledger.hasActiveProviderTasks()).toBe(false);
            expect(ledger.apply({ type: 'started', resumed: true, sessionId: 's1', taskId: 'agent-1' })).toBe(true);
            expect(activeTaskIds(ledger)).toEqual(['agent-1']);
        }
    });

    it('makes update/notification terminal aliases idempotent in either order without clearing a sibling session', () => {
        const terminalRows = [
            {
                type: 'system',
                subtype: 'task_updated',
                session_id: 's1',
                task_id: 'same',
                patch: { status: 'killed' },
            },
            {
                type: 'system',
                subtype: 'task_notification',
                session_id: 's1',
                task_id: 'same',
                status: 'stopped',
            },
        ];
        for (const rows of [terminalRows, [...terminalRows].reverse()]) {
            const ledger = createClaudeProviderActivityLedger();
            ledger.apply({ type: 'started', sessionId: 's1', taskId: 'same' });
            ledger.apply({ type: 'started', sessionId: 's2', taskId: 'same' });
            const [first, second] = rows.map(readActivity);
            if (!first || !second) throw new Error('expected exact terminal activity');

            expect(ledger.apply(first)).toBe(true);
            expect(ledger.apply(second)).toBe(false);
            expect(ledger.getActiveProviderTasks()).toEqual([{ sessionId: 's2', taskId: 'same' }]);
        }
    });
});
