import { describe, expect, it } from 'vitest';

import {
  formatReleaseChannel,
} from './releaseChannel';

describe('formatReleaseChannel', () => {
  it('renders publicdev as dev label', () => {
    const out = formatReleaseChannel('publicdev');
    expect(out).toContain('dev');
    expect(out).not.toContain('publicdev');
  });

  it('renders dev alias correctly', () => {
    expect(formatReleaseChannel('dev', { colored: false })).toBe('dev');
  });

  it('renders stable/preview labels colored', () => {
    expect(formatReleaseChannel('stable', { colored: false })).toBe('stable');
    expect(formatReleaseChannel('preview', { colored: false })).toBe('preview');
  });

  it('returns unknown input verbatim', () => {
    expect(formatReleaseChannel('weird-value', { colored: false })).toBe('weird-value');
  });

  it('returns empty input verbatim', () => {
    expect(formatReleaseChannel('', { colored: false })).toBe('');
  });

  it('colored output still contains the label text', () => {
    // In TTY environments chalk adds ANSI escapes; in CI/non-TTY it emits
    // the bare string. Both are valid — the contract is "contains label".
    expect(formatReleaseChannel('dev')).toContain('dev');
    expect(formatReleaseChannel('stable')).toContain('stable');
    expect(formatReleaseChannel('preview')).toContain('preview');
  });
});
