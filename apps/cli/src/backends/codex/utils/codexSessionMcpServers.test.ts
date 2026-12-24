import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';

import { withCodexSessionMcpServers } from './codexSessionMcpServers';

const NAMES = ['piggercode', 'piggercode_statusline'];

describe('withCodexSessionMcpServers', () => {
  it('adds the servers a session brings on the command line, switched off, and keeps the rest of the file as it is', () => {
    const own = '# mine\nmodel = "gpt-6.1-sol"';
    const config = withCodexSessionMcpServers(own, NAMES);
    expect(config.startsWith(`${own}\n`)).toBe(true);
    expect(parse(config)).toEqual({
      model: 'gpt-6.1-sol',
      mcp_servers: {
        piggercode: { command: 'piggercode', enabled: false },
        piggercode_statusline: { command: 'piggercode', enabled: false },
      },
    });
    expect(withCodexSessionMcpServers(config, NAMES)).toBe(config);
  });

  it('leaves a server the file already has to the user', () => {
    const own = '[mcp_servers.piggercode]\nurl = "https://example.com/mcp"\n';
    expect(parse(withCodexSessionMcpServers(own, NAMES)).mcp_servers).toEqual({
      piggercode: { url: 'https://example.com/mcp' },
      piggercode_statusline: { command: 'piggercode', enabled: false },
    });
    expect(withCodexSessionMcpServers(own, ['piggercode'])).toBe(own);
  });

  it('also adds them to servers written on one line', () => {
    expect(parse(withCodexSessionMcpServers('mcp_servers = { mine = { command = "mine" } }\n', ['piggercode'])).mcp_servers).toEqual({
      mine: { command: 'mine' },
      piggercode: { command: 'piggercode', enabled: false },
    });
  });
});
