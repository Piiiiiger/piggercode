# Claude Feature Matrix

What PiggerCode does with Claude Code, and where that code is: an inventory for work on the code, not end-user docs.
Paths without a folder in front are in `apps/cli/src/backends/claude/`.

A session is Claude's own terminal. Up to CLI 0.3.83 there was also a chat that PiggerCode ran itself (over the Agent SDK,
an older stream-JSON runner and a "unified terminal" behind the chat); that code is in the repository's history. What stays
for chats still running from such a version is in [CLI architecture](cli-architecture.md#terminal-hosting-development).

## What runs Claude

| What | Where | How |
| --- | --- | --- |
| Session | `nativeTerminal/claudeNativeTerminal.ts`, `nativeTerminal/claudeNativeTerminalLaunch.ts`, run by `apps/cli/src/terminal/nativeTerminal/runNativeTerminal.ts` | Plain `claude` in a tmux window; see [Session spawning](cli-architecture.md#session-spawning). It takes the chosen model, permission mode, `plan` as agent mode, thinking level and Ultracode; `nativeTerminal/claudeTerminalLaunchOptions.ts` names every other choice, and a typed start or `session create` refuses it. |
| What a session shows | `nativeTerminal/claudeSessionStatusFollower.ts`, `nativeTerminal/claudeTranscriptTitleFollower.ts`, `unifiedTerminal/tuiControls/screenState.ts` | Working, waiting or idle from Claude's own status file, the title from its transcript, and open dialogs and limit notices from the screen. The recorded screens are in `unifiedTerminal/tuiControls/__fixtures__`. |
| Background run | `executionRuns/executionRunBackendFactory.ts`, `sdkAgentBackend/ClaudeSdkAgentBackend.ts`, `sdk/query.ts` | `claude` over stream-JSON with the user's normal configuration. Claude's own mode is pinned to `default`; `canCallTool` enforces the run's permission mode, and [a run that only looks](cli-architecture.md#runs-that-only-look) also has fewer tools. |
| Model list and commands for the new-session screen | `preflight/`, `models/resolveClaudeModelCatalog.ts`, `sessionControls/probeClaudeInstalledRuntimeCapabilities.ts` | The Anthropic Models API with the session's account, and a short start of `claude` for its commands and skills. A terminal looks up the thinking levels of an unlisted model in the same catalog. |

## Conversations found on a computer

| What | Where | How |
| --- | --- | --- |
| List | `directSessions/listClaudeSessionCandidates.ts`, `apps/ui/sources/agents/providers/claude/directSessions/resolveClaudeBrowseSourceOptions.ts` | One source, `{ kind: 'claudeConfig' }`: the files under `projects/` in Claude's configuration folder; titles are read when shown. The list names no folder. |
| Open | `apps/cli/src/api/machine/rpcHandlers.directSessions.ts`, `apps/cli/src/api/directSessions/linking/ensureDirectSessionLink.ts`, `directSessions/providerOps.ts` | A click in the list makes a session of the conversation, in the folder that the conversation itself names; the session's page then opens it in its terminal. |
| Read | `directSessions/pageClaudeTranscript.ts`, `directSessions/readAfterClaudeTranscript.ts`, `directSessions/mapClaudeJsonlLineToDirectMessages.ts` | Pages backwards from the end and follows new lines. |
| Take over | `directSessions/providerOps.ts`, `apps/cli/src/api/directSessions/takeover/resolveDirectTakeoverSpawnOptions.ts`, `apps/cli/src/api/machine/rpcHandlers.directSessions.ts` | Opens the conversation as a session: Claude's terminal with `--resume`. |
| Move to another computer | `handoff/exportClaudeSessionBundle.ts`, `handoff/importClaudeSessionBundle.ts`, `sessionHandoff/` | The transcript file goes to the other computer's Claude folder; the session is reopened there. |

A takeover keeps the current native config environment when the linked conversation is in the configured folder, including
an unset `CLAUDE_CONFIG_DIR`: a resolved path alone does not say which native credentials belong to it. An explicit value
is kept, and a link to another folder keeps that folder. A handoff and a bundle import use the same rule for the computer
they arrive on. The rule cannot recover the original sign-in of older links.

A transcript row is read by one parser, `utils/parseRawJsonLines.ts`. Two kinds of native rows become conversation there:

- Messages of another Claude session (`attachments/claudePeerMessageProjection.ts`): text with the sender's name. Queued
  commands of the user and queue operations stay internal.
- Settled notifications of a task (`taskNotifications/claudeTaskLifecycleEnvelope.ts`): the result of the tool call that
  started the agent. Only a notification with Claude's own origin counts, never copied text.

The app leaves out Claude's internal records by `providers.claude.isClaudeInternalEventType` (`@piggercode/agents`), also in
rows an older version stored; a type nobody knows is still shown as unsupported output.

## Which background tasks of a run still work

A background run is not idle while an agent or command it started in the background still works. The prompt itself ends
with its `result` all the same, and the next one can be sent; a run that asks for a single answer is over then.
`providerActivity/createClaudeProviderActivityLedger.ts` keeps that list from the typed rows of the stream:

- `task_started` opens a task. An agent may also run in the foreground, so its row counts only with `is_backgrounded: true`
  (Claude 2.1.291 sends it); a row without a type, `plan` and `dream` do not count, a type nobody knows does.
- The answer to an agent's launch opens it as well, and `resumedAgentId` in an answer to `SendMessage` opens it again.
- `task_notification` and `task_updated` with an end state close it, and so does the failed `SendMessage` that says the user
  had stopped the agent (2.1.296). A task that has ended is not opened by a launch row that arrives late.
- An agent that reports `completed` while agents it started still work (`parent_task_id`; 2.1.302) only waits for them: it
  does not keep the run from being idle, and its own `task_progress` afterwards makes it active again.
- Rows of another Claude session change nothing.

## Which prompt of a run an answer belongs to

A run can ask more than once: for the JSON its first answer lacked, with later messages, or anew after a cancel.
`sdkAgentBackend/ClaudeSdkAgentBackend.ts` gives every prompt a `uuid` and starts Claude with `--replay-user-messages`.
What Claude Code 1.0.128, 2.0.5, 2.1.123, 2.1.300 and 2.1.358 do:

- They repeat a prompt under its `uuid` when they take it up. The answer and the next `result` belong to that prompt. A
  message added to a running turn is repeated as well and shares that turn's `result`; one that came too late is answered
  by itself, and that answer leads the next one if a later prompt waits already. A cancelled prompt gets a `result` too;
  what Claude still says for it once the next prompt has been sent is left out.
- A prompt that a `UserPromptSubmit` hook refuses is not repeated, and before 2.1.300 neither are Claude's own commands.
  Each still has a `result`, in the order they were sent, so it goes to the oldest prompt without one.
- When a command in the background ends, Claude begins a turn by itself. Its `result` belongs to no prompt and says so with
  `origin.kind: 'task-notification'`. 2.1.123 has no `origin`: a prompt sent during such a turn can end with it.
- A message that a hook refuses in the middle of a turn has neither a repetition nor a `result`. If it was the prompt that
  follows a cancelled one, the run waits until it is stopped.
- `num_turns` counts the steps for one prompt, and in 1.0.128 and 2.0.5 those of the whole process. It assigns nothing.

## Accounts and settings

| What | Where | How |
| --- | --- | --- |
| Sign-in found on the computer | `cli/auth/claudeCliAuthSpec.ts` | `ANTHROPIC_API_KEY`, then `ANTHROPIC_AUTH_TOKEN`, then Claude's credentials file; without one, what `claude auth status` says (macOS keeps the sign-in in the Keychain). |
| Adding an account | `cloud/connect.ts`, `cloud/authenticateClaudeSubscriptionOauth.ts` | OAuth or a setup token for `claude-subscription`; a plain key for `anthropic`. OAuth is refused for `anthropic`. |
| Third-party account | `connectedServices/claudeConnectedServiceIds.ts`, `apps/ui/sources/components/settings/connectedServices/thirdParty/` | `anthropic-compatible`, added in the app only: a key together with the address of a service that speaks Anthropic's protocol and the names of its models. See [Third-party accounts](#third-party-accounts). |
| Account of a session or run | `connectedServices/` | Each account has its own Claude folder; a refresh replaces credentials in it and leaves history and configuration alone. The rules are in [CLI architecture](cli-architecture.md). |
| Installing the program | `packages/agents/src/providers/providerCliRuntime.ts` | The user's own `claude` first; otherwise Anthropic's installer. |

The settings of `packages/agents/src/providerSettings/definitions/claudeRemote.ts`: `claudeDynamicModelProbeEnabled` (ask
Anthropic for the account's models), `claudeRemoteSettingSourcesV2` with its predecessor `claudeRemoteSettingSources`
(which settings files the commands suggested for a new session are read from, those of a folder only once it is
[trusted](cli-architecture.md#folders-nobody-has-trusted-yet); a terminal session always loads all of them), and `claudeCodeIncludeInNativeHistory` below.

### Third-party accounts

A third-party account is a key, an address, a model name and, if the user gives them, a second model for small tasks and a
context length. They are one record: with readable storage the relay can read all of it, with end-to-end encryption none.

- The address is the account's identity. It cannot be changed, because its key was entered for it; another address is another
  account. `http` is accepted only for this machine and for IP addresses that are not on the internet
  (`packages/protocol/src/connect/connectedServiceEndpoint.ts`), and such an address means the machine that runs the agent.
- The session gets address, key and models from the account alone (`connectedServices/materializeClaudeKeyAuth.ts`). None of
  them comes from the computer, the user's Claude settings, a profile, the start command or the settings of the folder:
  with `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1` `claude` ignores what a settings file names for them. It also runs with
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, because its reports go to Anthropic. PiggerCode asks no such address for a
  model list; the list is the account's own names.
- It needs Claude Code 2.1.300 or later (`connectedServices/requireClaudeForThirdPartyAccount.ts`). By their
  [change log](https://code.claude.com/docs/en/changelog), versions before 2.1.299 also send such a key to Anthropic, with
  requests of their own, and those before 2.1.300 take a proxy or certificates from a project's settings. At every start
  and switch the machine looks for the program, runs it with `--version` and hands its absolute path over with the account
  (`PIGGERCODE_CLAUDE_PATH`); the terminal or background run starts that path and looks for nothing itself. The machine's
  own environment decides, not a path in the start command. An own `PIGGERCODE_CLAUDE_PATH` has to be absolute. A session
  started on such an account keeps the program when it moves on to another; one that was only moved there for a while goes
  back to the one it found itself. An account of Anthropic is not asked for a version. The program has 15 seconds to say its
  version: a terminal waits 45 for a switch, and no setting makes it longer.
- Tried with Claude Code 2.1.300 and 2.1.358 in a network of their own, in eleven folders whose
  `.claude/settings.local.json` named another address, key, login token, key helper, header, model or cloud, or switched the
  variable above off: every request went to the account's address, with its key and none of the folder's. Without the
  variable the folder's address got the account's key.
- The app starts a new session on a third-party account by itself only when there is neither a subscription nor a usable key
  of Anthropic, and says who bills it. Nothing else chooses one, and nothing replaces one that is missing or cannot be used:
  the session does not start, and a running one stops with a message. A person can move a session between Anthropic and a
  third party.
- The status line shows neither costs nor limits for such a conversation: both are Anthropic's.

The app fills in address, models and context length for the services in
`apps/ui/sources/sync/domains/connectedServices/thirdPartyAccountPresets.ts`; each entry names the page of the provider it was
taken from.

### Background runs in Claude's own history

`claudeCodeIncludeInNativeHistory` (an account setting, off by default; a missing or malformed value leaves it off) starts
background runs and the command probe with `CLAUDE_CODE_ENTRYPOINT=piggercode` (`spawn/resolveClaudeSessionEnvOverlay.ts`).
`prepareClaudeSubprocessEnv` (`spawn/buildClaudeSubprocessEnv.ts`) removes the markers a nested `claude` would inherit and
puts back only such an explicit value. A terminal needs none of this: it is `claude` itself.

Basis: Claude 2.1.283 and 2.1.296 write `sdk-cli` instead of `cli` for a run without a terminal, and the VS Code extension
2.1.296 leaves out `sdk-cli`, `sdk-ts` and `sdk-py`; another value is kept. The value also changes the client platform Claude
reports, the preview of its questions and which built-in agents it offers; it is no documented switch for billing or quota.
That such a run then shows up in VS Code was not tried with a real account.

## Tests

`apps/cli/src/backends/claude/**/*.test.ts`, among them whole screens recorded from the real Claude
(`unifiedTerminal/tuiControls/screenState.recordedScreens.test.ts`). After an update of Claude that changes a screen, record it
into the folder of that version and add what the parser must find there.
