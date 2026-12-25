import { describe, expect, it } from 'vitest';
import { parsePowerShellStartProcessPid } from './visibleConsoleSpawn';

describe('visibleConsoleSpawn', () => {
  it('parses a pid from powershell output', () => {
    expect(parsePowerShellStartProcessPid('12345\r\n')).toBe(12345);
  });

  it('parses pid from noisy multiline output', () => {
    expect(parsePowerShellStartProcessPid('Starting process...\r\nPID: 43210\r\n')).toBe(43210);
  });

  it('parses pid from UTF-16-ish output that includes NUL separators', () => {
    expect(parsePowerShellStartProcessPid('4\u00003\u00002\u00001\u00000\r\n')).toBe(43210);
  });

  it('returns null when powershell output has no pid', () => {
    expect(parsePowerShellStartProcessPid('oops')).toBeNull();
    expect(parsePowerShellStartProcessPid('')).toBeNull();
  });
});
