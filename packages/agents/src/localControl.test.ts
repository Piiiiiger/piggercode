import { describe, expect, it } from 'vitest';

import {
  getAgentLocalControlCapability,
  getAgentLocalControlCapabilityForSession,
  usesProviderAttachForLocalControl,
} from './localControl';

describe('agent local control capability', () => {

  it('exposes tmux-backed exclusive local control for claude', () => {
    expect(getAgentLocalControlCapability('claude')).toEqual({
      supported: true,
      topology: 'exclusive',
      attachStrategy: 'tmux',
    });
    expect(usesProviderAttachForLocalControl('claude')).toBe(false);
  });

  it('projects Codex local control from the persisted runtime kind', () => {
    expect(getAgentLocalControlCapabilityForSession({
      agentId: 'codex',
      metadata: { codexBackendMode: 'appServer' },
    })).toEqual({
      supported: true,
      topology: 'shared',
      attachStrategy: 'provider_attach',
    });
    expect(getAgentLocalControlCapabilityForSession({
      agentId: 'codex',
      metadata: { codexBackendMode: 'acp' },
    })).toEqual({
      supported: true,
      topology: 'exclusive',
      attachStrategy: 'tmux',
    });
  });

  it.each([
    ['its backend mode', { codexBackendMode: 'appServer' }],
    ['its runtime descriptor', {
      codexRuntimeDescriptorV1: { v: 1, provider: 'codex', backendMode: 'appServer', vendorSessionId: 'thread-1' },
    }],
  ])('attaches to the terminal of a Codex session that was an app-server chat and still records %s', (_what, recorded) => {
    expect(getAgentLocalControlCapabilityForSession({
      agentId: 'codex',
      metadata: { ...recorded, nativeTerminal: true },
    })).toEqual({
      supported: true,
      topology: 'exclusive',
      attachStrategy: 'tmux',
    });
  });

});
