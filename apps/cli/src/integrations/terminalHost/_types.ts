import type { TerminalHostKind } from '@piggercode/agents';
import type { AttachSurfaceStaticMetadataV1 } from '@piggercode/protocol';

export type { TerminalHostKind } from '@piggercode/agents';

declare const terminalAttachmentIdBrand: unique symbol;

export type TerminalAttachmentId = string & Readonly<{
  [terminalAttachmentIdBrand]: 'TerminalAttachmentId';
}>;

export type TerminalHostAttachMetadata = AttachSurfaceStaticMetadataV1 & Readonly<{
  attachStrategy: 'terminal_host';
}>;

export type TerminalHostHandle = Readonly<{
  attachmentId?: TerminalAttachmentId;
  kind: TerminalHostKind;
  sessionName: string;
  paneId?: string;
  socketDir?: string;
  socketPath?: string;
  terminalId?: string;
  expectedCommandFragments?: readonly string[];
  attachMetadata: TerminalHostAttachMetadata;
}>;

/** `inconclusive`: the host gave no answer, which says nothing about the session in it. */
export type TerminalHostLiveness = 'alive' | 'dead' | 'inconclusive';

/** What the daemon still does with a session's terminal host: look whether it lives, and close it. */
export type TerminalHostAdapter = Readonly<{
  kind: TerminalHostKind;
  evaluateLiveness(handle: TerminalHostHandle): Promise<TerminalHostLiveness>;
  dispose(handle: TerminalHostHandle): Promise<void>;
}>;
