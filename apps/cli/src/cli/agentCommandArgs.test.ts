import { describe, expect, it } from 'vitest';

import { parseAgentCommandArgs } from './agentCommandArgs';

describe('parseAgentCommandArgs', () => {
  it('reads the options of a typed start, with the value after a space or an equals sign', () => {
    expect(parseAgentCommandArgs([
      '--model', 'gpt-5-codex-high',
      '--permission-mode=readonly',
      '--auth=cs:group:main',
      '-C', '/repo',
      '-r', 'conversation-1',
    ])).toMatchObject({
      startedByService: false,
      modelId: 'gpt-5-codex-high',
      permissionMode: 'read-only',
      account: 'cs:group:main',
      directory: '/repo',
      resume: 'conversation-1',
      unknown: [],
    });
  });

  it.each([
    ['full-access', 'yolo'],
    ['bypass-permissions', 'bypassPermissions'],
    ['accept-edits', 'acceptEdits'],
    ['ask', 'default'],
    ['plan', 'plan'],
  ])('takes the permission mode %s as %s', (typed, mode) => {
    expect(parseAgentCommandArgs(['--permission-mode', typed]).permissionMode).toBe(mode);
  });

  it('takes --auto and --yolo as short permission modes', () => {
    expect(parseAgentCommandArgs(['--auto']).permissionMode).toBe('safe-yolo');
    expect(parseAgentCommandArgs(['--yolo']).permissionMode).toBe('yolo');
  });

  it('keeps apart every word it does not know, with its place among the others', () => {
    expect(parseAgentCommandArgs(['fix this', '--chrome', '--model', 'opus', '--settings', 'x.json', '--tmux=1']).unknown)
      .toEqual(['fix this', '--chrome', '--settings', 'x.json', '--tmux=1']);
    expect(parseAgentCommandArgs(['constructor', '--toString', '--yolo=no']).unknown)
      .toEqual(['constructor', '--toString', '--yolo=no']);
    expect(parseAgentCommandArgs(['--launch-profile', 'work', '--profile=work']).unknown)
      .toEqual(['--launch-profile', 'work', '--profile=work']);
  });

  it.each([
    [['--model'], 'Missing value for --model'],
    [['--model', '--yolo'], 'Missing value for --model'],
    [['--permission-mode='], 'Missing value for --permission-mode'],
    [['--resume'], 'piggercode resume'],
    [['--permission-mode', 'nope'], 'Expected one of:'],
    [['--started-by', 'me'], 'Invalid --started-by'],
    [['--auth', 'default', '--auth-json', '{}'], 'Choose one account'],
    [['--auth', 'cs:a', '--connected-services', 'cs:b'], 'Choose one account'],
  ])('refuses %j', (args, reason) => {
    expect(() => parseAgentCommandArgs(args)).toThrow(reason);
  });
});
