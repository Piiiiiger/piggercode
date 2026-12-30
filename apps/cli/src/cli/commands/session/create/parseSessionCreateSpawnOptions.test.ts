import { describe, expect, it } from 'vitest';

import { parseSessionCreateSpawnOptions, SESSION_CREATE_USAGE } from './parseSessionCreateSpawnOptions';

describe('parseSessionCreateSpawnOptions', () => {
  it.each([
    ['read_only', 'read-only'],
    ['read-only', 'read-only'],
    ['default', 'default'],
    ['safe-yolo', 'safe-yolo'],
    ['yolo', 'yolo'],
    ['plan', 'plan'],
  ])('normalizes permission mode %s to %s', (input, expected) => {
    expect(parseSessionCreateSpawnOptions([
      '--permission-mode', input,
    ]).start.input.permissionMode).toBe(expected);
  });

  it('rejects unsupported nonblank permission modes', () => {
    expect(() => parseSessionCreateSpawnOptions([
      '--permission-mode', 'surprise-me',
    ])).toThrow('Invalid --permission-mode');
  });

  it('preserves exact nonblank opaque model and mode flag values', () => {
    const parsed = parseSessionCreateSpawnOptions([
      '--model', ' model-a\t',
      '--mode', ' plan\t',
    ]);

    expect(parsed.start.input).toEqual(expect.objectContaining({
      modelId: ' model-a\t',
      agentModeId: ' plan\t',
    }));
  });

  it('takes the agent mode under the name a typed start uses, too', () => {
    expect(parseSessionCreateSpawnOptions(['--agent-mode', 'plan']).start.input.agentModeId).toBe('plan');
  });

  it('preserves exact nonblank opaque config option ids and string values', () => {
    const parsed = parseSessionCreateSpawnOptions([
      '--config-option', ' effort = high ',
      '--reasoning-effort', ' xhigh\t',
    ]);

    expect(parsed.start.input.configOptions).toEqual({
      ' effort ': ' high ',
      reasoning_effort: ' xhigh\t',
    });
  });

  it('normalizes rich create flags into generic spawn action input', () => {
    const parsed = parseSessionCreateSpawnOptions(
      [
        '--path',
        '/repo',
        '--backend',
        'agent:claude',
        '--title',
        'Spawn title',
        '--tag',
        'spawn-tag',
        '--prompt',
        'Start here',
        '--model',
        'claude-opus-4-8',
        '--permission-mode',
        'acceptEdits',
        '--mode',
        'plan',
        '--config-option',
        'reasoning_effort=xhigh',
        '--config-option',
        'temperature=0.4',
        '--ultracode',
        '--env',
        'FEATURE_FLAG=enabled',
        '--env',
        'EMPTY_VALUE=',
        '--connected-services-json',
        JSON.stringify({
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': { source: 'native' },
          },
        }),
        '--terminal-json',
        JSON.stringify({
          mode: 'tmux',
          tmux: { sessionName: 'spawn', isolated: true },
        }),
        '--host',
        'leeroy-mbp',
        '--machine-id',
        'machine-1',
      ],
    );

    expect(parsed).toEqual({
      spawnAttemptId: null,
      resumeSpawnAttempt: false,
      start: {
        agentId: 'claude',
        account: null,
        input: {
          path: '/repo',
          title: 'Spawn title',
          tag: 'spawn-tag',
          initialMessage: 'Start here',
          modelId: 'claude-opus-4-8',
          permissionMode: 'acceptEdits',
          agentModeId: 'plan',
          environmentVariables: {
            FEATURE_FLAG: 'enabled',
            EMPTY_VALUE: '',
          },
          connectedServices: {
            v: 1,
            bindingsByServiceId: {
              'claude-subscription': { source: 'native' },
            },
          },
          terminal: {
            mode: 'tmux',
            tmux: { sessionName: 'spawn', isolated: true },
          },
          host: 'leeroy-mbp',
          machineId: 'machine-1',
          configOptions: {
            reasoning_effort: 'xhigh',
            temperature: 0.4,
            ultracode: true,
          },
        },
      },
    });
  });

  it.each([
    ['--transcript-storage', 'direct'],
    ['--codex-backend-mode', 'acp'],
    ['--runtime-descriptor-json', '{}'],
    ['--agent-runtime-descriptor-json', '{}'],
    ['--mcp-selection-json', '{}'],
  ])('refuses %s by name: the terminal of an agent takes no such choice', (flag, value) => {
    expect(() => parseSessionCreateSpawnOptions([flag, value])).toThrow(`Invalid ${flag}:`);
    expect(() => parseSessionCreateSpawnOptions([`${flag}=${value}`])).toThrow(`Invalid ${flag}:`);
    expect(SESSION_CREATE_USAGE).not.toContain(flag);
  });

  it('opens the session at the tmux place that is named, and at no other host', () => {
    expect(parseSessionCreateSpawnOptions(['--terminal-json', '{"tmux":{"sessionName":"work"}}']).start.input.terminal)
      .toEqual({ mode: 'tmux', tmux: { sessionName: 'work' } });
    expect(() => parseSessionCreateSpawnOptions(['--terminal-json', '{"mode":"zellij"}'])).toThrow('"zellij"');
    expect(() => parseSessionCreateSpawnOptions(['--terminal-json', '{"herdr":{"sessionName":"work"}}'])).toThrow('"herdr"');
    expect(() => parseSessionCreateSpawnOptions(['--terminal-json', '{"mode":"tmux","pane":1}'])).toThrow('Invalid --terminal-json');
  });

  it('takes one agent that PiggerCode runs', () => {
    expect(parseSessionCreateSpawnOptions(['--backend', 'codex']).start.agentId).toBe('codex');
    expect(parseSessionCreateSpawnOptions(['--agent', 'agent:agy']).start.agentId).toBe('agy');
    expect(parseSessionCreateSpawnOptions([]).start.agentId).toBe('claude');
    expect(() => parseSessionCreateSpawnOptions(['--backend', 'claude,codex'])).toThrow('Usage:');
    expect(() => parseSessionCreateSpawnOptions(['--backend', 'opencode'])).toThrow('Unknown agent "opencode"');
  });

  it('requires and preserves a stable attempt id for resolve-only retries', () => {
    expect(() => parseSessionCreateSpawnOptions(['--spawn-attempt-id', 'attempt\n2']))
      .toThrow('Invalid --spawn-attempt-id.');
    expect(() => parseSessionCreateSpawnOptions(['--resume-spawn-attempt']))
      .toThrow('Invalid --resume-spawn-attempt without --spawn-attempt-id.');

    expect(parseSessionCreateSpawnOptions([
      '--spawn-attempt-id', 'attempt-1',
      '--resume-spawn-attempt',
    ])).toMatchObject({
      spawnAttemptId: 'attempt-1',
      resumeSpawnAttempt: true,
    });
  });

  it('keeps canonical --config-overrides-json separate from convenience config flags', () => {
    const parsed = parseSessionCreateSpawnOptions(
      [
        '--config-overrides-json',
        JSON.stringify({
          v: 1,
          updatedAt: 10,
          overrides: {
            reasoning_effort: { updatedAt: 10, value: 'high' },
          },
        }),
        '--config-option',
        'foo=true',
        '--ultracode',
      ],
    );

    expect(parsed.start.input).toEqual(expect.objectContaining({
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 10,
        overrides: {
          reasoning_effort: { updatedAt: 10, value: 'high' },
        },
      },
      configOptions: {
        foo: true,
        ultracode: true,
      },
    }));
  });

  it('rejects malformed config override JSON without echoing the value', () => {
    expect(() => parseSessionCreateSpawnOptions(
      ['--config-overrides-json', '{"secret":"do-not-print"'],
    )).toThrow('Invalid --config-overrides-json');
  });

  it('rejects malformed rich JSON flags without echoing values', () => {
    expect(() => parseSessionCreateSpawnOptions(
      ['--connected-services-json', '{"token":"do-not-print"'],
    )).toThrow('Invalid --connected-services-json');
  });

  it('parses the concise auth selector and keeps it out of the spawn wire shape', () => {
    const parsed = parseSessionCreateSpawnOptions([
      '--backend', 'agent:codex',
      '--auth', 'cs:group:happier',
    ]);

    expect(parsed.start.account).toEqual({
      kind: 'connected',
      serviceId: null,
      selection: 'group',
      id: 'happier',
    });
    expect(parsed.start.input).not.toHaveProperty('connectedServices');
  });

  it('accepts the readable alias and rejects competing auth inputs', () => {
    expect(parseSessionCreateSpawnOptions([
      '--connected-services', 'cs:profile:work',
    ]).start.account).toEqual({ kind: 'connected', serviceId: null, selection: 'profile', id: 'work' });

    expect(() => parseSessionCreateSpawnOptions([
      '--auth', 'default',
      '--connected-services-json', '{"v":1,"bindingsByServiceId":{}}',
    ])).toThrow('Choose only one connected-services auth option');
  });

  it.each([
    ['--launch-profile', ['--launch-profile', 'work']],
    ['--launch-profile', ['--launch-profile=work']],
    ['--profile', ['--profile', 'work']],
    ['--profile', ['--profile=work']],
    ['--profile', ['--profile']],
  ])('refuses %s, given as %j, rather than starting without the variables it once stood for', (flag, options) => {
    expect(() => parseSessionCreateSpawnOptions(options)).toThrow(`Invalid ${flag}:`);
    expect(SESSION_CREATE_USAGE).not.toContain(flag);
  });

  it('takes a text as it is, also when it begins like a refused option', () => {
    const text = '--profile=work stopped working, why?';

    expect(parseSessionCreateSpawnOptions(['--prompt', text, '--title', '--launch-profile=work']).start.input)
      .toMatchObject({ initialMessage: text, title: '--launch-profile=work' });
  });
});
