import { describe, expect, it } from 'vitest';

import { parseAgentCommandArgs } from '@/cli/agentCommandArgs';
import { buildHappySessionControlArgs } from './sessionSpawnArgs';

describe('buildHappySessionControlArgs', () => {
  it('says everything the runner is to take over, and the runner reads it back as it was', () => {
    const args = buildHappySessionControlArgs({
      resume: '  conversation-id  ',
      existingSessionId: ' session-id ',
      permissionMode: 'safe-yolo',
      // Opaque names of the agent: passed on to the letter.
      agentModeId: ' plan ',
      modelId: ' model-a ',
    });

    expect(args).toEqual([
      '--resume', 'conversation-id',
      '--existing-session', 'session-id',
      '--native-terminal',
      '--permission-mode', 'safe-yolo',
      '--agent-mode', ' plan ',
      '--model', ' model-a ',
    ]);
    expect(parseAgentCommandArgs(['--started-by', 'daemon', ...args])).toMatchObject({
      startedByService: true,
      resume: 'conversation-id',
      existingSessionId: 'session-id',
      permissionMode: 'safe-yolo',
      agentModeId: ' plan ',
      modelId: ' model-a ',
      unknown: [],
    });
  });

  it('leaves out what is not set or blank', () => {
    expect(buildHappySessionControlArgs({ modelId: '   ', permissionMode: ' ', resume: '' })).toEqual(['--native-terminal']);
  });

  it('normalizes yolo to a Claude-compatible permission token for built-in Claude sessions', () => {
    expect(buildHappySessionControlArgs({
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'yolo',
    })).toEqual(['--native-terminal', '--permission-mode', 'bypassPermissions']);
  });

  it('keeps safe-yolo as the PiggerCode intent for built-in Claude child sessions', () => {
    expect(buildHappySessionControlArgs({
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'safe-yolo',
    })).toEqual(['--native-terminal', '--permission-mode', 'safe-yolo']);
  });
});
