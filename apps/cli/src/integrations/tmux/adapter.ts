import { randomUUID } from 'node:crypto';

import type { TerminalHostAdapter, TerminalHostHandle } from '../terminalHost/_types';

import { formatTmuxSessionIdentifier } from './identifiers';
import { evaluateTmuxPaneLiveness } from './paneLiveness';
import { TmuxUtilities } from './TmuxUtilities';

function targetFromHandle(handle: TerminalHostHandle): string {
  // Window IDs are reused after a server restart. Keep the exact owning session.
  return formatTmuxSessionIdentifier({
    session: handle.sessionName,
    window: handle.paneId?.trim(),
  }, { exactSession: true });
}

export function resolveTmuxCommandEnvironmentForHostHandle(
  handle: TerminalHostHandle,
): Record<string, string> | undefined {
  const tmuxTmpDir = typeof handle.socketDir === 'string' ? handle.socketDir.trim() : '';
  return tmuxTmpDir ? { TMUX_TMPDIR: tmuxTmpDir } : undefined;
}

export function createTmuxPromptBufferName(): string {
  return `happier_prompt_${randomUUID().replace(/-/g, '')}`;
}

export function createTmuxTerminalHostAdapter(params?: Readonly<{ tmux?: TmuxUtilities }>): TerminalHostAdapter {
  const tmux = params?.tmux ?? new TmuxUtilities();
  const tmuxForHandle = (handle: TerminalHostHandle): TmuxUtilities => {
    if (params?.tmux) return params.tmux;
    const environment = resolveTmuxCommandEnvironmentForHostHandle(handle);
    return environment ? new TmuxUtilities(undefined, environment) : tmux;
  };

  return {
    kind: 'tmux',
    async evaluateLiveness(handle) {
      const handleTmux = tmuxForHandle(handle);
      return await evaluateTmuxPaneLiveness({
        target: targetFromHandle(handle),
        executor: (args) => handleTmux.executeTmuxCommand([...args]),
      });
    },
    async dispose(handle: TerminalHostHandle) {
      const handleTmux = tmuxForHandle(handle);
      if (handle.attachMetadata.topology === 'exclusive') {
        const result = await handleTmux.executeTmuxCommand(['kill-session'], targetFromHandle({ ...handle, paneId: undefined }));
        if (!result || result.returncode !== 0) {
          throw new Error(`Failed to destroy owned tmux session ${handle.sessionName}`);
        }
        return;
      }
      if (!handle.paneId?.trim()) {
        throw new Error('Cannot destroy shared tmux terminal host without its owned window id');
      }
      const removed = await handleTmux.killWindow(targetFromHandle(handle));
      if (!removed) {
        throw new Error(`Failed to destroy owned tmux window ${targetFromHandle(handle)}`);
      }
    },
  };
}
