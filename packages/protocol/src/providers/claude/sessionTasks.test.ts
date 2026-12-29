import { describe, expect, it } from 'vitest';

import {
    isClaudeAsyncAgentLaunchToolResult,
    normalizeClaudeActivityStatusSignal,
    normalizeClaudeAgentSdkProviderTaskId,
    normalizeClaudeAgentSdkProviderTaskStatus,
} from './sessionTasks.js';

describe('normalizeClaudeActivityStatusSignal (canonical Claude status classifier)', () => {
    it('normalizes SDK task ids and statuses without losing SDK terminal vocabulary', () => {
        expect(normalizeClaudeAgentSdkProviderTaskId(' task-1 ')).toBe('task-1');
        expect(normalizeClaudeAgentSdkProviderTaskId('   ')).toBeNull();
        expect(normalizeClaudeAgentSdkProviderTaskId(42)).toBeNull();

        expect(normalizeClaudeAgentSdkProviderTaskStatus(' Succeeded ')).toBe('succeeded');
    });

    it('maps the full Claude activity vocabulary to neutral 7-value status', () => {
        expect(normalizeClaudeActivityStatusSignal('pending')).toBe('pending');
        expect(normalizeClaudeActivityStatusSignal('running')).toBe('active');
        expect(normalizeClaudeActivityStatusSignal('in_progress')).toBe('active');
        expect(normalizeClaudeActivityStatusSignal('active')).toBe('active');
        expect(normalizeClaudeActivityStatusSignal('progress')).toBe('active');
        expect(normalizeClaudeActivityStatusSignal('completed')).toBe('complete');
        expect(normalizeClaudeActivityStatusSignal('complete')).toBe('complete');
        expect(normalizeClaudeActivityStatusSignal('done')).toBe('complete');
        expect(normalizeClaudeActivityStatusSignal('succeeded')).toBe('complete');
        expect(normalizeClaudeActivityStatusSignal('success')).toBe('complete');
        expect(normalizeClaudeActivityStatusSignal('failed')).toBe('failed');
        expect(normalizeClaudeActivityStatusSignal('error')).toBe('failed');
        expect(normalizeClaudeActivityStatusSignal('errored')).toBe('failed');
        expect(normalizeClaudeActivityStatusSignal('blocked')).toBe('blocked');
        expect(normalizeClaudeActivityStatusSignal('cancelled')).toBe('cancelled');
        expect(normalizeClaudeActivityStatusSignal('canceled')).toBe('cancelled');
        expect(normalizeClaudeActivityStatusSignal('stopped')).toBe('cancelled');
        expect(normalizeClaudeActivityStatusSignal('killed')).toBe('cancelled');
        expect(normalizeClaudeActivityStatusSignal('aborted')).toBe('cancelled');
        expect(normalizeClaudeActivityStatusSignal('interrupted')).toBe('cancelled');
    });

    /**
     * `start` is the state Claude's live Dynamic Workflow stream gives an agent the moment it
     * launches — OBSERVED on claude 2.1.231, where every `workflow_agent` entry arrives as
     * `state: "start"` and only later becomes `progress`/`done`. Falling through to `unknown` left
     * every freshly launched workflow agent classified as neither running nor finished, which for a
     * short agent is its entire visible life.
     */
    it('treats a launching workflow agent (state "start") as active', () => {
        expect(normalizeClaudeActivityStatusSignal('start')).toBe('active');
        expect(normalizeClaudeActivityStatusSignal('START')).toBe('active');
        expect(normalizeClaudeActivityStatusSignal(' start ')).toBe('active');
    });

    it('treats task_started / task_progress event types as active when status is absent', () => {
        expect(normalizeClaudeActivityStatusSignal(undefined, 'task_started')).toBe('active');
        expect(normalizeClaudeActivityStatusSignal(null, 'task_progress')).toBe('active');
    });

    it('maps missing/unknown signals to unknown', () => {
        expect(normalizeClaudeActivityStatusSignal(undefined)).toBe('unknown');
        expect(normalizeClaudeActivityStatusSignal(null)).toBe('unknown');
        expect(normalizeClaudeActivityStatusSignal('weird')).toBe('unknown');
        expect(normalizeClaudeActivityStatusSignal(42)).toBe('unknown');
    });

});

/**
 * OBSERVED (live Claude session d85429b7, 2026-08-17): every generic subagent launch returns
 * `{ isAsync: true, status: 'async_launched', agentId, outputFile }` within milliseconds while the
 * agent runs on. Two packages read that same fact through different envelopes, so the unwrapping is
 * part of the contract, not an implementation detail of either consumer.
 */
describe('isClaudeAsyncAgentLaunchToolResult', () => {
    const ACKNOWLEDGEMENT = {
        isAsync: true,
        status: 'async_launched',
        agentId: 'aec7336148831a599',
        outputFile: '/tmp/tasks/aec7336148831a599.output',
    };

    it('recognises the acknowledgement as an object', () => {
        expect(isClaudeAsyncAgentLaunchToolResult(ACKNOWLEDGEMENT)).toBe(true);
    });

    it('recognises it through the transcript envelope, which JSON-encodes the tool result', () => {
        expect(isClaudeAsyncAgentLaunchToolResult(JSON.stringify(ACKNOWLEDGEMENT))).toBe(true);
    });

    it('recognises it through the SDK log-converter envelope, which nests the object', () => {
        expect(isClaudeAsyncAgentLaunchToolResult({ tool_use_result: ACKNOWLEDGEMENT })).toBe(true);
        expect(isClaudeAsyncAgentLaunchToolResult({ toolUseResult: ACKNOWLEDGEMENT })).toBe(true);
        expect(isClaudeAsyncAgentLaunchToolResult(JSON.stringify({ toolUseResult: ACKNOWLEDGEMENT }))).toBe(true);
    });

    it('recognises a remote launch, which is the same claim about a different runner', () => {
        expect(isClaudeAsyncAgentLaunchToolResult({ status: 'remote_launched', agentId: 'a1' })).toBe(true);
    });

    it('does not claim a launch for a real result, a terminal status, or unparseable prose', () => {
        expect(isClaudeAsyncAgentLaunchToolResult('All six findings closed at one owner each.')).toBe(false);
        expect(isClaudeAsyncAgentLaunchToolResult({ status: 'completed', agentId: 'a1' })).toBe(false);
        expect(isClaudeAsyncAgentLaunchToolResult({ stdout: 'ok', exit_code: 0 })).toBe(false);
        // A subagent may well REPORT the word in its own output; only the typed status counts.
        expect(isClaudeAsyncAgentLaunchToolResult('status: async_launched')).toBe(false);
    });

    it('answers false rather than throwing for anything unrecognised', () => {
        expect(isClaudeAsyncAgentLaunchToolResult(undefined)).toBe(false);
        expect(isClaudeAsyncAgentLaunchToolResult(null)).toBe(false);
        expect(isClaudeAsyncAgentLaunchToolResult(42)).toBe(false);
        expect(isClaudeAsyncAgentLaunchToolResult([ACKNOWLEDGEMENT])).toBe(false);
        expect(isClaudeAsyncAgentLaunchToolResult('{ not json')).toBe(false);
    });
});
