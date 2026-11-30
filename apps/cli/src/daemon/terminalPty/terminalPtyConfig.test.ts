import { describe, expect, it } from 'vitest';

import { readDaemonTerminalPtyConfig } from './terminalPtyConfig';

describe('readDaemonTerminalPtyConfig', () => {
  it('defaults enabled to true', () => {
    expect(readDaemonTerminalPtyConfig({}).enabled).toBe(true);
  });

  it('treats invalid truthy strings as fallback (enabled remains true by default)', () => {
    expect(readDaemonTerminalPtyConfig({ PIGGERCODE_DAEMON_TERMINAL_ENABLED: 'nope' }).enabled).toBe(true);
  });

  it('accepts short tokens like y/n', () => {
    expect(readDaemonTerminalPtyConfig({ PIGGERCODE_DAEMON_TERMINAL_ENABLED: 'y' }).enabled).toBe(true);
    expect(readDaemonTerminalPtyConfig({ PIGGERCODE_DAEMON_TERMINAL_ENABLED: 'n' }).enabled).toBe(false);
  });

  it('sizes the default buffer and read batch for full-screen truecolor terminal bursts', () => {
    const config = readDaemonTerminalPtyConfig({});
    expect(config.sessionManager.bufferMaxBytes).toBe(4_000_000);
    expect(config.readDefaults.maxBytes).toBe(256 * 1024);
  });
});
