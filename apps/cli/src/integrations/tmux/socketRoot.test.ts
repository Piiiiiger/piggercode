import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createTmuxTerminalHostAdapter } from './adapter';
import { prepareTmuxSocketRoot, resolveMacOSTmuxSocketRoot } from './socketRoot';
import { TmuxUtilities } from './TmuxUtilities';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, mkdir: vi.fn(fs.mkdir) };
});

describe('managed macOS tmux socket roots', () => {
  it('scopes exclusive macOS tmux terminal hosts to the running executable while keeping shared hosts unscoped', async () => {
    const spawnSpy = vi.spyOn(TmuxUtilities.prototype, 'spawnInTmux').mockResolvedValue({
      success: true,
      sessionName: 'happy',
      windowName: 'happy',
      windowId: '@1',
    });
    try {
      const adapterA = createTmuxTerminalHostAdapter({
        happyHomeDir: '/Users/user/.piggercode',
        socketRuntime: { platform: 'darwin', execPath: '/versions/0.3.60/piggercode', uid: 501 },
      });
      const adapterB = createTmuxTerminalHostAdapter({
        happyHomeDir: '/Users/user/.piggercode',
        socketRuntime: { platform: 'darwin', execPath: '/versions/0.3.62/piggercode', uid: 501 },
      });

      const handleA = await adapterA.createOrAttachHost({
        sessionName: 'happy',
        workingDirectory: '/workspace',
        spawnArgv: ['/bin/piggercode'],
        spawnEnv: {},
        isolatedEnv: true,
      });
      const handleB = await adapterB.createOrAttachHost({
        sessionName: 'happy',
        workingDirectory: '/workspace',
        spawnArgv: ['/bin/piggercode'],
        spawnEnv: {},
        isolatedEnv: true,
      });
      const sharedHandle = await adapterB.createOrAttachHost({
        sessionName: 'happy',
        topology: 'shared',
        workingDirectory: '/workspace',
        spawnArgv: ['/bin/piggercode'],
        spawnEnv: {},
        isolatedEnv: false,
      });

      expect(handleA.socketDir).toMatch(/^\/tmp\/piggercode-tmux-501-[0-9a-f]{24}$/u);
      expect(handleB.socketDir).toMatch(/^\/tmp\/piggercode-tmux-501-[0-9a-f]{24}$/u);
      expect(handleA.socketDir).not.toBe(handleB.socketDir);
      expect(sharedHandle.socketDir).toBeUndefined();
    } finally {
      spawnSpy.mockRestore();
    }
  });

  it.skipIf(process.getuid === undefined)(
    'rejects an unsafe pre-existing /tmp/piggercode-tmux-<uid>-* socket root before contacting tmux without changing its permissions',
    async () => {
      const uid = process.getuid!();
      const root = `/tmp/piggercode-tmux-${uid}-${randomBytes(12).toString('hex')}`;
      mkdirSync(root, { mode: 0o755 });
      chmodSync(root, 0o755);

      const tmux = new TmuxUtilities('happy', { TMUX_TMPDIR: root });
      const executeSpy = vi.spyOn(tmux, 'executeTmuxCommand').mockResolvedValue({
        returncode: 0,
        stdout: '',
        stderr: '',
        command: ['list-sessions'],
      });

      try {
        const result = await tmux.spawnInTmux(['/bin/echo', 'hi'], { sessionName: 'happy' });
        expect(result.success).toBe(false);
        expect(executeSpy).not.toHaveBeenCalled();
        expect(lstatSync(root).mode & 0o777).toBe(0o755);
      } finally {
        executeSpy.mockRestore();
        rmSync(root, { force: true, recursive: true });
      }
    },
  );

  it.skipIf(process.getuid === undefined)(
    'rejects a concurrently created unsafe socket root without changing its permissions',
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'pc-tmux-root-'));
      const root = resolveMacOSTmuxSocketRoot(home, {
        platform: 'darwin',
        execPath: process.execPath,
        uid: process.getuid?.(),
      });
      if (!root) throw new Error('Expected a managed socket root');

      const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      vi.mocked(mkdir).mockImplementationOnce(async (...args) => {
        await fs.mkdir(root, { mode: 0o755 });
        await fs.chmod(root, 0o755);
        return fs.mkdir(...args);
      });

      try {
        await expect(prepareTmuxSocketRoot(root)).rejects.toThrow();
        expect(lstatSync(root).mode & 0o777).toBe(0o755);
      } finally {
        rmSync(root, { force: true, recursive: true });
        rmSync(home, { force: true, recursive: true });
      }
    },
  );
});
