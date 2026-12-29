import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hasClaudeConversationBegun } from '@/backends/claude/connectedServices/hasClaudeConversationBegun';
import { getProjectPath } from '@/backends/claude/utils/path';
import { fakeServerSession } from '@/terminal/nativeTerminal/nativeTerminalSession.testkit';

import { followClaudeConversation } from './claudeConversationFollower';

let root = '';
let directory = '';
let worktree = '';
let claudeConfigDir = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'claude-conversation-'));
  directory = join(root, 'repo');
  worktree = join(root, 'repo-tree');
  claudeConfigDir = join(root, 'config');
  await Promise.all([directory, worktree, getProjectPath(directory, claudeConfigDir)].map((dir) => mkdir(dir, { recursive: true })));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const transcriptOf = (claudeSessionId: string, folder = directory) => join(getProjectPath(folder, claudeConfigDir), `${claudeSessionId}.jsonl`);

/** What Claude writes when it names a conversation. */
async function nameConversation(claudeSessionId: string, title: string, folder = directory): Promise<void> {
  await mkdir(dirname(transcriptOf(claudeSessionId, folder)), { recursive: true });
  await appendFile(transcriptOf(claudeSessionId, folder), `${JSON.stringify({ type: 'ai-title', aiTitle: title, sessionId: claudeSessionId })}\n`);
}

/** A session whose Claude was started with the conversation `c-1`. */
async function follow(recorded: Readonly<{ summary?: { text: string; updatedAt: number } }> = {}) {
  const server = fakeServerSession();
  await server.session.updateMetadata((metadata) => ({ ...metadata, claudeSessionId: 'c-1', ...recorded }));
  const updateMetadata = vi.mocked(server.session.updateMetadata);
  updateMetadata.mockClear();
  const shown: unknown[] = [];
  const conversation = followClaudeConversation({
    session: server.session,
    claudeConfigDir,
    directory,
    started: { claudeSessionId: 'c-1', transcriptPath: transcriptOf('c-1') },
    onShown: (file) => shown.push(file),
  });
  return { ...conversation, shown, updateMetadata, metadata: server.metadata };
}

/** A write the relay has not answered yet. */
function holdNextWrite(updateMetadata: Awaited<ReturnType<typeof follow>>['updateMetadata']): (error: Error) => void {
  let reject: (error: Error) => void = () => undefined;
  updateMetadata.mockImplementationOnce(() => new Promise<void>((_resolve, rejectWrite) => {
    reject = rejectWrite;
  }));
  return (error) => reject(error);
}

describe('followClaudeConversation', () => {
  describe('with the conversation Claude was started with', () => {
    it('names the session after the title Claude gives it', async () => {
      await nameConversation('c-1', 'Fix login');
      const { metadata, stop } = await follow();
      try {
        await vi.waitFor(() => expect(metadata()).toMatchObject({
          summary: { text: 'Fix login' },
          providerSessionInfoV1: { provider: 'claude', sessionId: 'c-1', title: 'Fix login' },
        }));
      } finally {
        await stop();
      }
    });

    it('names the session again after a write the relay rejected, once Claude writes more', async () => {
      await nameConversation('c-1', 'Fix login');
      const { metadata, updateMetadata, stop } = await follow();
      updateMetadata.mockRejectedValueOnce(new Error('relay away'));
      try {
        await vi.waitFor(() => expect(updateMetadata).toHaveBeenCalledTimes(1));
        await appendFile(transcriptOf('c-1'), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'and the tests' } })}\n`);
        await vi.waitFor(() => expect(metadata()).toMatchObject({ summary: { text: 'Fix login' } }));
      } finally {
        await stop();
      }
    });

    it('takes a title Claude gives while the relay has not answered yet', async () => {
      await nameConversation('c-1', 'Fix login');
      const { metadata, updateMetadata, stop } = await follow();
      const reject = holdNextWrite(updateMetadata);
      try {
        await vi.waitFor(() => expect(updateMetadata).toHaveBeenCalledTimes(1));
        await nameConversation('c-1', 'Fix login and the tests');
        await new Promise((resolve) => setTimeout(resolve, 300));
        reject(new Error('relay away'));
        await vi.waitFor(() => expect(metadata()).toMatchObject({ summary: { text: 'Fix login and the tests' } }));
      } finally {
        await stop();
      }
    });

    it('writes nothing while Claude goes on showing it', async () => {
      const { show, shown, updateMetadata, stop } = await follow();
      show({ claudeSessionId: 'c-1', cwd: directory });
      show({ claudeSessionId: 'c-1', cwd: directory });
      await stop();
      expect(updateMetadata).not.toHaveBeenCalled();
      expect(shown).toEqual([]);
    });
  });

  it('goes over to the conversation Claude shows now, whose title replaces the old one once it has one', async () => {
    await nameConversation('c-1', 'Fix login');
    const { show, shown, metadata, stop } = await follow();
    try {
      await vi.waitFor(() => expect(metadata()).toMatchObject({ summary: { text: 'Fix login' } }));

      show({ claudeSessionId: 'c-2', cwd: directory });
      await vi.waitFor(() => expect(metadata()).toMatchObject({ claudeSessionId: 'c-2', summary: { text: 'Fix login' } }));
      expect(shown).toEqual([{ claudeSessionId: 'c-2', transcriptPath: transcriptOf('c-2') }]);

      // What Claude still writes to the conversation it left names nothing.
      await nameConversation('c-1', 'A late name');
      await nameConversation('c-2', 'Write the docs');
      await vi.waitFor(() => expect(metadata()).toMatchObject({
        summary: { text: 'Write the docs' },
        providerSessionInfoV1: { sessionId: 'c-2', title: 'Write the docs' },
      }));
    } finally {
      await stop();
    }
  });

  it('opens the conversation of a `/clear` again although an older session\'s title never said whose it is', async () => {
    const { show, metadata, stop } = await follow({ summary: { text: 'Named long ago', updatedAt: 1 } });
    const hasBegun = async (conversationId: string) => await hasClaudeConversationBegun({
      conversationId,
      workingDirectory: directory,
      metadata: metadata(),
      connectedServices: { v: 1, bindingsByServiceId: {} },
      activeServerDir: root,
      processEnv: { CLAUDE_CONFIG_DIR: claudeConfigDir },
    });
    expect(await hasBegun('c-1')).toBe(true);

    show({ claudeSessionId: 'c-2', cwd: directory });
    await stop();
    expect(metadata()).toMatchObject({ claudeSessionId: 'c-2', summary: { text: 'Named long ago' } });
    expect(await hasBegun('c-2')).toBe(false);
    expect(await hasBegun('c-1')).toBe(true);
  });

  it('records only the newest of several conversations shown while the relay did not answer', async () => {
    const { show, metadata, updateMetadata, stop } = await follow();
    const reject = holdNextWrite(updateMetadata);
    try {
      show({ claudeSessionId: 'c-2', cwd: directory });
      show({ claudeSessionId: 'c-3', cwd: directory });
      expect(updateMetadata).toHaveBeenCalledTimes(1);
      reject(new Error('relay away'));
      await vi.waitFor(() => expect(metadata().claudeSessionId).toBe('c-3'));
      expect(updateMetadata).toHaveBeenCalledTimes(2);
    } finally {
      await stop();
    }
  });

  it('tries a write the relay rejected again at the next look, not at once', async () => {
    const { show, metadata, updateMetadata, stop } = await follow();
    updateMetadata.mockRejectedValueOnce(new Error('relay away'));
    try {
      show({ claudeSessionId: 'c-2', cwd: directory });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(updateMetadata).toHaveBeenCalledTimes(1);
      show({ claudeSessionId: 'c-2', cwd: directory });
      await vi.waitFor(() => expect(metadata().claudeSessionId).toBe('c-2'));
    } finally {
      await stop();
    }
  });

  it('follows the file of the conversation when Claude moves it to a worktree', async () => {
    await nameConversation('c-1', 'Fix login');
    const { show, shown, metadata, updateMetadata, stop } = await follow();
    try {
      await vi.waitFor(() => expect(metadata()).toMatchObject({ summary: { text: 'Fix login' } }));
      const written = updateMetadata.mock.calls.length;

      await mkdir(dirname(transcriptOf('c-1', worktree)), { recursive: true });
      await rename(transcriptOf('c-1'), transcriptOf('c-1', worktree));
      show({ claudeSessionId: 'c-1', cwd: worktree });
      expect(shown).toEqual([{ claudeSessionId: 'c-1', transcriptPath: transcriptOf('c-1', worktree) }]);
      await nameConversation('c-1', 'Fix login in a worktree', worktree);
      await vi.waitFor(() => expect(metadata()).toMatchObject({ claudeSessionId: 'c-1', summary: { text: 'Fix login in a worktree' } }));
      // Neither the id nor the title it had already is written again.
      expect(updateMetadata.mock.calls.length).toBe(written + 1);
    } finally {
      await stop();
    }
  });

  it('stays with a file Claude goes on writing in another folder\'s project', async () => {
    // `claude --resume` opens a conversation of any folder, and writes on where it found it.
    const elsewhere = join(claudeConfigDir, 'projects', 'elsewhere', 'c-1.jsonl');
    await mkdir(dirname(elsewhere), { recursive: true });
    await writeFile(elsewhere, '');
    const server = fakeServerSession();
    const onShown = vi.fn();
    const { show, stop } = followClaudeConversation({
      session: server.session,
      claudeConfigDir,
      directory,
      started: { claudeSessionId: 'c-1', transcriptPath: elsewhere },
      onShown,
    });
    show({ claudeSessionId: 'c-1', cwd: directory });
    await stop();
    expect(onShown).not.toHaveBeenCalled();
  });

  describe('when it stops', () => {
    it('ends only once the conversation shown last is recorded', async () => {
      const { show, metadata, updateMetadata, stop } = await follow();
      const reject = holdNextWrite(updateMetadata);
      show({ claudeSessionId: 'c-2', cwd: directory });
      const stopped = stop();
      reject(new Error('relay away'));
      await stopped;
      expect(metadata().claudeSessionId).toBe('c-2');
    });

    it('gives up after two more tries', async () => {
      const { show, updateMetadata, stop } = await follow();
      updateMetadata.mockRejectedValue(new Error('relay away'));
      show({ claudeSessionId: 'c-2', cwd: directory });
      await stop();
      expect(updateMetadata).toHaveBeenCalledTimes(3);
    });
  });
});
