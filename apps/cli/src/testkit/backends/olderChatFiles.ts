import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AttachmentBoundClaudeEndpointState } from '@/backends/claude/endpointRecovery/claudeEndpointArtifacts';
import type { BorrowedTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';

/** The file a Claude chat of an older version (up to 0.3.83) wrote beside its terminal host. */
export async function writeOlderClaudeChatEndpointFile(params: Readonly<{
    happyHomeDir: string;
    sessionId: string;
    endpointState: AttachmentBoundClaudeEndpointState;
}>): Promise<void> {
    const directory = join(
        params.happyHomeDir, 'providers', 'claude', 'endpoint-recovery', encodeURIComponent(params.sessionId),
    );
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(
        join(directory, `${encodeURIComponent(params.endpointState.attachmentId)}.json`),
        JSON.stringify(params.endpointState),
        { encoding: 'utf8', mode: 0o600 },
    );
}

/** The record that a chat of an older version (up to 0.3.83) left when it was started in the user's own terminal. */
export async function writeOlderChatBorrowedTerminalFile(params: Readonly<{
    happyHomeDir: string;
    sessionId: string;
    attachmentId: string;
    handle: Omit<BorrowedTerminalAttachmentInfo['handle'], 'attachmentId'>;
    terminal: BorrowedTerminalAttachmentInfo['terminal'];
}>): Promise<void> {
    const { happyHomeDir, sessionId, attachmentId, handle, terminal } = params;
    const directory = join(happyHomeDir, 'terminal', 'sessions');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(
        join(directory, `${encodeURIComponent(sessionId)}.json`),
        JSON.stringify({
            version: 3, lifecycle: 'borrowed', attachmentId, sessionId, handle: { ...handle, attachmentId }, terminal, updatedAt: 1,
        }),
        { encoding: 'utf8', mode: 0o600 },
    );
}
