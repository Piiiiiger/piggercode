import { describe, expect, it, vi } from 'vitest';
import axios, { AxiosHeaders } from 'axios';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { readTerminalAttachmentInfo, writeTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { retireExactTerminalControlServiceability } from './retireTerminalControlServiceability';

// Socket.IO is an external network boundary. A superseded projection must not write to it.
vi.mock('socket.io-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('socket.io-client')>(),
  io: () => { throw new Error('unexpected_projection_write'); },
}));

import type { TerminalHostAdapter, TerminalHostHandle, TerminalHostLiveness } from '@/integrations/terminalHost/_types';
import { resolveZellijSocketDir } from '@/integrations/zellij/socketDir';
import type { BoundTerminalAttachmentInfo, TerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { hasClaudeEndpointDescriptorForSession } from '@/backends/claude/endpointRecovery/claudeEndpointArtifacts';
import { writeOlderClaudeChatEndpointFile } from '@/testkit/backends/olderChatFiles';
import { PreviousTerminalHostFenceError, releasePreviousClaudeTerminalHost } from './releasePreviousClaudeTerminalHost';

const sessionId = 'sess-claude';

const handle: TerminalHostHandle = {
  kind: 'tmux',
  sessionName: 'happier-sess-claude',
  paneId: 'claude.1',
  attachMetadata: {
    attachStrategy: 'terminal_host',
    topology: 'shared',
    locality: 'same_machine',
    liveProbe: 'required',
  },
};

const legacyAttachment: TerminalAttachmentInfo = {
  version: 1,
  sessionId,
  terminal: { mode: 'tmux', tmux: { target: 'happier-sess-claude:claude.1' } },
  updatedAt: 1,
};

function boundAttachment(id: string): BoundTerminalAttachmentInfo {
  const attachmentId = id as BoundTerminalAttachmentInfo['attachmentId'];
  return { version: 2, attachmentId, sessionId, handle: { ...handle, attachmentId }, terminal: legacyAttachment.terminal, updatedAt: 1 };
}

/** What a Claude chat of an older version left beside its terminal host. */
async function writeOldChatDescriptor(happyHomeDir: string, attachmentId: string): Promise<void> {
  await writeOlderClaudeChatEndpointFile({
    happyHomeDir,
    sessionId,
    endpointState: {
      v: 2,
      attachmentId,
      hookServerPort: 43123,
      hookPluginDir: null,
      hookSettingsPath: '/tmp/happier/hooks/session-hook.json',
      mcpUrl: 'http://127.0.0.1:43124',
      mcpPort: 43124,
    },
  });
}

/** A terminal host whose windows answer the given liveness; `dispose` is the only thing that may close one. */
function terminalHost(evaluateLiveness: (candidate: TerminalHostHandle) => Promise<TerminalHostLiveness>, kind: TerminalHostAdapter['kind'] = 'tmux') {
  return {
    kind,
    evaluateLiveness: vi.fn(evaluateLiveness),
    dispose: vi.fn(async () => undefined),
  } satisfies TerminalHostAdapter;
}
const openWindow = async (): Promise<TerminalHostLiveness> => 'alive';
const goneWindow = async (): Promise<TerminalHostLiveness> => 'dead';

type ReleaseParams = Parameters<typeof releasePreviousClaudeTerminalHost>[0];
function releaseInput(host: TerminalHostAdapter, overrides: Partial<ReleaseParams>): ReleaseParams {
  return {
    happyHomeDir: '/tmp/happy',
    sessionId,
    loadTerminalHostAdapters: async () => ({ [host.kind]: host }),
    proveExactSessionRunnerAbsent: async () => true,
    retireExactTerminalControlServiceability: async () => undefined,
    ...overrides,
  };
}

describe('releasePreviousClaudeTerminalHost', () => {
  it('closes the host an older Claude chat left open once its runner is proven gone', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'claude-old-chat-host-' }, async ({ homeDir }) => {
      const attachment = boundAttachment('attachment-old-chat');
      await writeOldChatDescriptor(homeDir, attachment.attachmentId);
      const host = terminalHost(openWindow);
      const removeTerminalAttachmentInfo = vi.fn(async () => true);
      const onExactTerminalAttachmentRetired = vi.fn(async () => undefined);

      await releasePreviousClaudeTerminalHost(releaseInput(host, {
        happyHomeDir: homeDir,
        readTerminalAttachmentInfo: async () => attachment,
        removeTerminalAttachmentInfo,
        onExactTerminalAttachmentRetired,
      }));

      expect(host.dispose).toHaveBeenCalledWith(attachment.handle);
      expect(removeTerminalAttachmentInfo).toHaveBeenCalledWith({
        happyHomeDir: homeDir,
        sessionId,
        expectedAttachmentId: attachment.attachmentId,
        expectedTerminal: attachment.terminal,
      });
      expect(onExactTerminalAttachmentRetired).toHaveBeenCalledWith({ happyHomeDir: homeDir, sessionId, attachmentInfo: attachment });
    });
  });

  it.each([
    ['the runner of the old chat may still live', true, false],
    ['nothing says an old chat left the window', false, true],
  ])('refuses the start while the window is open and %s', async (_case, oldChat, runnerAbsent) => {
    await withConfiguredDaemonTestHome({ prefix: 'claude-open-window-' }, async ({ homeDir }) => {
      const attachment = boundAttachment('attachment-open');
      if (oldChat) await writeOldChatDescriptor(homeDir, attachment.attachmentId);
      const host = terminalHost(openWindow);
      const removeTerminalAttachmentInfo = vi.fn(async () => true);

      await expect(releasePreviousClaudeTerminalHost(releaseInput(host, {
        happyHomeDir: homeDir,
        readTerminalAttachmentInfo: async () => attachment,
        removeTerminalAttachmentInfo,
        proveExactSessionRunnerAbsent: async () => runnerAbsent,
      }))).rejects.toMatchObject({ name: PreviousTerminalHostFenceError.name, reason: 'previous_host_still_open' });

      expect(host.dispose).not.toHaveBeenCalled();
      expect(removeTerminalAttachmentInfo).not.toHaveBeenCalled();
      expect(await hasClaudeEndpointDescriptorForSession({ happyHomeDir: homeDir, sessionId })).toBe(oldChat);
    });
  });

  it('retires a dead legacy attachment without inferring destructive ownership', async () => {
    const removeTerminalAttachmentInfo = vi.fn(async () => true);
    const host = terminalHost(goneWindow);

    await releasePreviousClaudeTerminalHost(releaseInput(host, {
      readTerminalAttachmentInfo: async () => legacyAttachment,
      removeTerminalAttachmentInfo,
    }));

    expect(host.dispose).not.toHaveBeenCalled();
    expect(removeTerminalAttachmentInfo).toHaveBeenCalledWith({
      happyHomeDir: '/tmp/happy',
      sessionId,
      expectedLegacyAttachment: legacyAttachment,
    });
  });

  it('uses the released v1 Zellij writer socket root to prove an abandoned attachment dead', async () => {
    const happyHomeDir = '/tmp/happier/released-v1-home-with-a-long-enough-path-to-exercise-socket-shortening';
    const releasedV1Attachment: TerminalAttachmentInfo = {
      version: 1,
      sessionId,
      terminal: {
        mode: 'zellij',
        zellij: {
          sessionName: 'happier-claude-unified-released-v1',
          paneId: 'terminal_1',
        },
      },
      updatedAt: 1,
    };
    const expectedSocketDir = resolveZellijSocketDir(happyHomeDir);
    const removeTerminalAttachmentInfo = vi.fn(async () => true);
    const host = terminalHost(async (candidate) => candidate.socketDir === expectedSocketDir
      ? await goneWindow()
      : 'inconclusive', 'zellij');

    await releasePreviousClaudeTerminalHost(releaseInput(host, {
      happyHomeDir,
      readTerminalAttachmentInfo: async () => releasedV1Attachment,
      removeTerminalAttachmentInfo,
    }));

    expect(host.evaluateLiveness).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'zellij',
      sessionName: 'happier-claude-unified-released-v1',
      paneId: 'terminal_1',
      socketDir: expectedSocketDir,
    }));
    expect(host.dispose).not.toHaveBeenCalled();
    expect(removeTerminalAttachmentInfo).toHaveBeenCalledWith({
      happyHomeDir,
      sessionId,
      expectedLegacyAttachment: releasedV1Attachment,
    });
  });

  it('lets a reopened session start even when the cleanup after its closed window fails', async () => {
    const attachment = boundAttachment('attachment-gone');
    const host = terminalHost(goneWindow);
    const removeTerminalAttachmentInfo = vi.fn(async () => true);
    const retireServiceability = vi.fn(async () => 'retired' as const);

    await releasePreviousClaudeTerminalHost(releaseInput(host, {
      readTerminalAttachmentInfo: async () => attachment,
      removeTerminalAttachmentInfo,
      onExactTerminalAttachmentRetired: async () => { throw new Error('provider cleanup failed'); },
      retireExactTerminalControlServiceability: retireServiceability,
    }));

    expect(host.dispose).not.toHaveBeenCalled();
    expect(removeTerminalAttachmentInfo).toHaveBeenCalledWith({
      happyHomeDir: '/tmp/happy',
      sessionId,
      expectedAttachmentId: attachment.attachmentId,
      expectedTerminal: attachment.terminal,
    });
    expect(retireServiceability).toHaveBeenCalledWith({ happyHomeDir: '/tmp/happy', sessionId, attachmentInfo: attachment });
  });

  it('resumes after positive old-host retirement without changing a newer remote projection', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'claude-retirement-superseded-' }, async ({ homeDir }) => {
      const { attachmentId, handle: boundHandle, terminal } = boundAttachment('attachment-dead-superseded');
      await writeTerminalAttachmentInfo({ happyHomeDir: homeDir, sessionId, attachmentId, handle: boundHandle, terminal });
      const metadata = JSON.stringify({
        terminal: { mode: 'tmux', controlServiceabilityV1: {
          v: 1, attachmentId: 'replacement-attachment', state: 'servable', observedAt: 20,
        } },
        unrelated: 'retained',
      });
      const raw = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata });
      const get = vi.spyOn(axios, 'get').mockResolvedValue({
        status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() }, data: { session: raw },
      });
      try {
        const host = terminalHost(goneWindow);

        await releasePreviousClaudeTerminalHost(releaseInput(host, {
          happyHomeDir: homeDir,
          retireExactTerminalControlServiceability: async ({ attachmentInfo }) => await retireExactTerminalControlServiceability({
            credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
            sessionId, attachmentId: attachmentInfo.attachmentId, terminalMode: attachmentInfo.terminal.mode,
          }),
          onExactTerminalAttachmentRetired: async () => undefined,
        }));

        expect(host.dispose).not.toHaveBeenCalled();
        expect(raw.metadata).toBe(metadata);
        await expect(readTerminalAttachmentInfo({ happyHomeDir: homeDir, sessionId })).resolves.toBeNull();
      } finally { get.mockRestore(); }
    });
  });

  it('retains the durable attachment and refuses the start while the host does not answer', async () => {
    const removeTerminalAttachmentInfo = vi.fn(async () => true);
    const host = terminalHost(async () => { throw new Error('terminal liveness probe timed out'); });

    await expect(releasePreviousClaudeTerminalHost(releaseInput(host, {
      readTerminalAttachmentInfo: async () => legacyAttachment,
      removeTerminalAttachmentInfo,
    }))).rejects.toMatchObject({ reason: 'host_probe_inconclusive' });

    expect(host.evaluateLiveness).toHaveBeenCalledTimes(2);
    expect(host.dispose).not.toHaveBeenCalled();
    expect(removeTerminalAttachmentInfo).not.toHaveBeenCalled();
  });
});
