# Codex Feature Matrix

What PiggerCode does with Codex, and where that code is: an inventory for work on the code, not end-user docs. Paths without
a folder in front are in `apps/cli/src/backends/codex/`.

A session is Codex's own terminal. Up to CLI 0.3.83 there was also a chat that PiggerCode ran itself over one of three
connections (app server, ACP, MCP); that code is in the repository's history, except what background runs still use. What
stays for chats still running from such a version is in [CLI architecture](cli-architecture.md#terminal-hosting-development).

## What runs Codex

| What | Where | How |
| --- | --- | --- |
| Session | `nativeTerminal/codexNativeTerminal.ts`, run by `apps/cli/src/terminal/nativeTerminal/runNativeTerminal.ts` | Plain `codex` in a tmux window; see [Session spawning](cli-architecture.md#session-spawning). It takes the chosen model, permission mode, thinking level and the speed `fast`; `nativeTerminal/codexTerminalLaunchOptions.ts` names every other choice, and a typed start or `session create` refuses it. |
| What a session shows | `nativeTerminal/codexTerminalFollower.ts`, `nativeTerminal/codexScreen.ts` | The thread, its title and whether Codex works or waits, all from the window title Codex writes. |
| The question whether to trust a folder | `nativeTerminal/codexFolderTrust.ts` | See [Session spawning](cli-architecture.md#session-spawning). |
| Permission mode | `utils/permissionModePolicy.ts` | One table for the terminal's `--ask-for-approval`/`--sandbox` and for the approval and sandbox policy of background runs. [Runs that only look](cli-architecture.md#runs-that-only-look) have limits of their own (`appServer/readOnlyThread.ts`). |
| Background run | `executionRuns/executionRunBackendFactory.ts`, `executionRuns/createCodexAppServerExecutionRunBackend.ts`, `acp/backend.ts`, `executionRuns/createCodexMcpExecutionRunBackend.ts` | Over `codex app-server`; without one over `codex-acp` when it is there, and otherwise over `codex mcp-server`. `PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT` (`appServer`, `acp`, `mcp`) or the account's Codex setting chooses another. A run that only looks uses the app server or fails. |
| Models and options for the new-session screen | `preflight/codexPreflightSessionControlsProbeAdapter.ts`, `appServer/sessionControlsMetadata.ts` | Asked of the app server with the session's account. |
| `codex-acp` | `acp/resolveCommand.ts`, `acp/runtimeInstallable.ts`, `daemon/spawnHooks.ts` | An optional install (Machine details → Installables). No session needs it. |

## Conversations found on a computer

| What | Where | How |
| --- | --- | --- |
| List | `directSessions/listCodexSessionCandidates.ts`, `appServer/session/listCodexDirectSessionCandidatesViaAppServer.ts`, `apps/ui/sources/agents/providers/codex/directSessions/resolveCodexBrowseSourceOptions.ts` | The user's Codex folder and those of accounts added in PiggerCode; the app server's `thread/list`, otherwise the recorded files. |
| Open | `apps/cli/src/api/machine/rpcHandlers.directSessions.ts`, `apps/cli/src/api/directSessions/linking/ensureDirectSessionLink.ts`, `directSessions/providerOps.ts` | A click in the list makes a session of the thread, in the thread's own folder; the session's page then opens it in its terminal. |
| Read | `directSessions/codexDirectTranscriptSource.ts`, `directSessions/pageCodexTranscript.ts`, `directSessions/readAfterCodexTranscript.ts`, `directSessions/mapCodexRolloutLineToDirectMessages.ts` | Pages backwards from the end and follows new lines; see below for the source. |
| Take over | `directSessions/providerOps.ts`, `apps/cli/src/api/directSessions/takeover/resolveDirectTakeoverSpawnOptions.ts`, `apps/cli/src/api/machine/rpcHandlers.directSessions.ts` | Opens the thread as a session: Codex's terminal with `resume <thread id>` and the thread's `CODEX_HOME`. |
| Fork | `appServer/nativeFork.ts`, `appServer/providerNativeForkHandler.ts`, `acp/forkContinuationHandler.ts` | Codex's own fork of the whole conversation; the new thread opens as a terminal. A fork from an earlier message does not exist for Codex. |
| Move to another computer | `handoff/exportCodexSessionBundle.ts`, `handoff/importCodexSessionBundle.ts`, `sessionHandoff/` | The recorded files go to the other computer's Codex folder; see below. |

Codex's internal Guardian reviews (its own approval checks) are left out of the list and the search by the source Codex
records (`isCodexGuardianReviewSource`), not by title. Ordinary reviews and agents Codex started stay in the list, and no
file or existing link is touched.

Reading, following and importing choose the source the same way: the recorded files first, and read-only
`thread/items/list` pages when the files are missing or paginated. An empty answer from Codex next to paginated files counts
as "not available", because Codex can recreate an empty database, unless none of those files continues another
(`history_base`) and none has anything after its `session_meta`, a thread that never ran a turn. History that cannot be read
is an error, never a complete transcript.

A handoff sends the thread's files, including the beginnings that a paginated `history_base` refers to. On the other
computer a matching beginning is used as it is, without cutting what follows; one that differs stops the import before any
file is written.

## Accounts

| What | Where | How |
| --- | --- | --- |
| Sign-in found on the computer | `cli/auth/codexCliAuthSpec.ts` | `codex login status`, then `OPENAI_API_KEY`; `auth.json` in Codex's folder counts only when the command gave no answer. |
| Adding an account | `cloud/connect.ts`, `cloud/authenticate.ts`, `cloud/deviceAuth.ts` | `openai-codex` by device code or by the address pasted after signing in; `openai` by key. |
| Account of a session or run | `connectedServices/` | Each account or pool has its own `CODEX_HOME`. A token Codex renewed itself stays as long as PiggerCode's own credential is unchanged. The rules are in [CLI architecture](cli-architecture.md). |

The daemon prepares the credentials of a pool. Applying a pool to a running Codex only checks what was prepared and never
rewrites a newer choice; a switch between single accounts is stored in the chosen account's home, not in the one the process
started with.

PiggerCode's own starts of `codex app-server`, `codex-acp` and `codex mcp-server` wait for each other until the one before is
ready or, having failed, gone: one lock per user of the computer (`utils/withCodexNativeStartupLock.ts`), because a starting
Codex changes a shared database and its built-in skills. A named profile of Codex has nothing to do with PiggerCode's accounts
and pools and stays as it is.

## Tests

`apps/cli/src/backends/codex/**/*.test.ts`. The stand-in app server for tests of other packages is
`packages/tests/src/testkit/fakeCodexAppServer.ts`.
