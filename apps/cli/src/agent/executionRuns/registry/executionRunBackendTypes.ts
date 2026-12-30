import type { AgentBackend } from '@/agent/core/AgentBackend';
import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type { SharedFolderSearchOffer } from '@/agent/executionRuns/sharedFolderSearch/createSharedFolderSearch';
import type { AcpConfigOptionOverridesV1 } from '@piggercode/protocol';

export type ExecutionRunBackendStartContext = Readonly<{
  intentInput?: unknown;
  retentionPolicy?: string;
  intent?: string;
  /**
   * The agent is to keep nothing of this conversation, so that it is in none of the lists the user goes through to
   * resume one: PiggerCode asked something for itself, the user did not begin a conversation.
   */
  leavesNoConversation?: boolean;
  /**
   * For how long the provider is to keep what this conversation sends, where the agent lets one choose: writing it
   * costs extra, the more the longer it is kept, and pays only when it is sent again. `none` for one question and one
   * answer, `5m` for work without pauses. Without it the agent chooses.
   */
  promptCache?: 'none' | '5m';
  /** The prompt says everything itself: the agent gets no tools and none of what it reads of its own accord. */
  standsAlone?: boolean;
}>;

export type ExecutionRunBackendIsolation = Readonly<{
  env?: Record<string, string>;
  workingDirectory?: string;
}>;

export type ExecutionRunBackendFactoryOptions = Readonly<{
  cwd: string;
  backendId: string;
  modelId?: string;
  /**
   * Optional canonical config-option overrides for the run (e.g. `reasoning_effort`), SAME shape as
   * session spawn's `sessionConfigOptionOverrides`. Providers extract the options they support
   * (e.g. Codex reasoning effort) and apply them to the spawned backend config.
   */
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  permissionMode: string;
  sharedFolderReadOnly?: boolean;
  /** Set for a run that may only look in a shared folder and has tools: the search its agent gets instead of its own. */
  sharedFolderSearch?: SharedFolderSearchOffer;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  permissionHandler: AcpPermissionHandler;
  start?: ExecutionRunBackendStartContext | null;
  isolation?: ExecutionRunBackendIsolation;
}>;

export type ExecutionRunBackendFactory = (opts: ExecutionRunBackendFactoryOptions) => AgentBackend;
