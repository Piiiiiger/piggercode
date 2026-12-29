import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { skipWithout } from '@/testkit/machineNeeds';

import { createNodePtyRelayProvider } from './nodePtyRelayProvider';
import type { PtyProcess, PtyProvider } from './ptyProvider';
import { createPythonPtyRelayProvider, resolvePythonPtyRelayExecutable } from './pythonPtyRelayProvider';

function canLoadNodePty(): boolean {
  try {
    createRequire(import.meta.url)('node-pty');
    return true;
  } catch {
    return false;
  }
}

/** Reports its window size at the start and at every window-change signal, then echoes what it reads, three times over. */
const PROGRAM = `
const size = () => process.stdout.write('[' + process.stdout.columns + 'x' + process.stdout.rows + ']');
process.on('SIGWINCH', () => { process.stdout._refreshSize(); size(); });
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (data) => {
  for (const part of data.split('!')) if (part) process.stdout.write(part + part + part);
  if (data.includes('!')) process.exit(7);
});
size();
`;

const helpers: ReadonlyArray<Readonly<{ helper: string; missing: boolean; provider: () => PtyProvider | null }>> = [
  {
    helper: 'Python',
    missing: skipWithout({ python3: resolvePythonPtyRelayExecutable() !== null }),
    provider: () => createPythonPtyRelayProvider(),
  },
  {
    helper: 'Node',
    missing: skipWithout({ 'node-pty': canLoadNodePty() }),
    provider: () => createNodePtyRelayProvider({ resolveNodeExecutable: () => process.execPath }),
  },
];

describe.skipIf(process.platform === 'win32').each(helpers)('a terminal owned by the $helper helper', ({ missing, provider }) => {
  async function withTerminal(run: (terminal: PtyProcess, output: () => string, exit: () => number | null) => Promise<void>): Promise<void> {
    await withTempDir('piggercode-relay-pty-', async (dir) => {
      const program = join(dir, 'program.cjs');
      writeFileSync(program, PROGRAM, 'utf8');
      const terminal = provider()!.spawn({
        file: process.execPath,
        args: [program],
        options: { name: 'xterm-256color', cols: 80, rows: 24, cwd: dir, env: { ...process.env } },
      });
      let output = '';
      let exitCode: number | null = null;
      terminal.onData((data) => { output += data; });
      terminal.onExit((event) => { exitCode = event.exitCode; });
      try {
        await expect.poll(() => output, { timeout: 10_000 }).toBe('[80x24]');
        output = '';
        await run(terminal, () => output, () => exitCode);
      } finally {
        terminal.kill();
      }
    });
  }

  it.skipIf(missing)('follows the window, and draws again when asked although the size is the same', async () => {
    await withTerminal(async (terminal, output) => {
      terminal.resize(132, 50);
      await expect.poll(output, { timeout: 10_000 }).toBe('[132x50]');

      terminal.redraw!();
      await expect.poll(output, { timeout: 10_000 }).toBe('[132x50][132x50]');
    });
  });

  it.skipIf(missing)('gives the program\'s own exit code although a resize comes as it ends', async () => {
    await withTerminal(async (terminal, _output, exit) => {
      terminal.write('!');
      for (let cols = 90; cols < 120; cols += 1) terminal.resize(cols, 30);

      await expect.poll(exit, { timeout: 10_000 }).toBe(7);
    });
  });

  it.skipIf(missing)('passes on a long paste whole while the program answers it, with a resize in the middle', async () => {
    await withTerminal(async (terminal, output, exit) => {
      const paste = 'é漢字 abc\r'.repeat(20_000);

      terminal.write(paste);
      terminal.resize(100, 30);
      terminal.write('end!');

      await expect.poll(exit, { timeout: 20_000 }).toBe(7);
      const answered = output().replace('[100x30]', '');
      expect(output()).toContain('[100x30]');
      expect(answered.length).toBe((paste.length + 'end'.length) * 3);
      expect(answered).not.toContain('\ufffd');
      expect(answered.endsWith('end')).toBe(true);
    });
  });
});
