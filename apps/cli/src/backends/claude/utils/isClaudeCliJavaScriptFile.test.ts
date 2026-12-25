import { expect, it } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isClaudeCliJavaScriptFile } from './isClaudeCliJavaScriptFile';

it.runIf(process.platform !== 'win32')('follows the selected Claude symlink to its target of the moment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'happier-claude-selected-symlink-'));
  const script = join(dir, 'cli.js');
  const native = join(dir, 'native');
  const selected = join(dir, 'claude');
  writeFileSync(script, '', { mode: 0o755 });
  writeFileSync(native, '', { mode: 0o755 });
  symlinkSync(script, selected);
  try {
    expect(isClaudeCliJavaScriptFile(selected)).toBe(true);
    unlinkSync(selected);
    symlinkSync(native, selected);
    expect(isClaudeCliJavaScriptFile(selected)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('leaves a missing executable to the launch boundary instead of failing classification', () => {
  const dir = mkdtempSync(join(tmpdir(), 'happier-claude-missing-launch-'));
  try {
    expect(isClaudeCliJavaScriptFile(join(dir, 'missing.js'))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it.runIf(process.platform !== 'win32')('handles a selected Claude symlink whose target disappeared', () => {
  const dir = mkdtempSync(join(tmpdir(), 'happier-claude-dangling-launch-'));
  const target = join(dir, 'cli.js');
  const selected = join(dir, 'claude');
  writeFileSync(target, '', { mode: 0o755 });
  symlinkSync(target, selected);
  try {
    expect(isClaudeCliJavaScriptFile(selected)).toBe(true);
    unlinkSync(target);
    expect(isClaudeCliJavaScriptFile(selected)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
