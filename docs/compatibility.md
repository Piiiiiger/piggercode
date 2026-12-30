# Compatibility and version skew

This document defines when PiggerCode preserves old behavior across UI, CLI, daemon, server, installers, and persisted state. The goal is safe upgrades and mixed-version operation without turning undeployed implementation history into permanent compatibility debt.

## Trigger

Apply this policy when a change affects a cross-component wire shape or semantic, persisted/session/settings data, schema or migration, feature/capability negotiation, installer or service state, upgrade/coexistence, or rollback. Routine internal refactors that leave these seams unchanged do not need a compatibility matrix or shim.

## Baseline classes

### Hard released obligations

- Active stable and preview releases count because both can exist on user machines or deployed infrastructure.
- Resolve each component independently. UI, CLI/daemon, server, desktop/mobile, and stack tags may point to different commits.
- Discover the current channel through rolling tags such as `cli-preview`, then record the immutable component version tag, commit, and relevant artifact/deploy evidence used by the check.
- Older releases count only when explicitly supported by policy or task scope; tag existence alone does not imply indefinite support.

### Non-obligations

- `dev`/`*-dev.*` builds, untagged commits, abandoned experiments, and undeployed internal module paths are not lasting compatibility contracts.
- Do not keep aliases or adapters solely for an atomic internal rename/move whose old path never shipped.
- Repository-specific predecessor rules may add a prospective baseline, but they do not convert every historical intermediate implementation into permanent support.

## Map the seam

For the changed concept, identify:

- the canonical domain owner;
- every producer, consumer, reader, writer, serializer, parser, and persisted artifact;
- the old/new component versions that can actually meet during rollout or rollback;
- the wire, semantic, persistence, and operational expectations at that seam;
- any existing split-brain, duplicate decision path, fallback, or compatibility adapter in the touched corridor.

An existing same-concept split-brain in the touched corridor must be consolidated at the canonical owner. A compatibility adapter may translate released shapes, but it must not independently decide domain behavior.

## Direction and rollout

### Self-hosted independent upgrades

Self-hosted operators can upgrade clients, daemons, relays, and persisted
state independently. Release evidence therefore covers the reachable
directions rather than imposing a fleet wait or a global cutover:

- current clients, CLI, and daemon against a supported older stable relay;
- bounded supported older client/daemon core flows against the current relay;
- persisted state from an older writer into current readers; and
- current writes into older readers only when supported rollback or
  coexistence makes that direction reachable.

The last direction is conditional, not an excuse to add dual writers or a
permanent fallback. The release agent derives the affected, reachable
directions from the actual diff and supported released baselines. Scripts prove
only named behaviors against exact artifacts; they do not issue a general
compatibility verdict. The named Docker relay-upgrade scenario is selected
automatically only when the release changes the server and a supported
published relay predecessor exists. Installer and broader Docker validation
remain risk-selected; deep certification owns cross-OS, provider, mobile, and
comprehensive review.
Product seams still own the actual compatibility implementation.

- New readers accept supported old shapes; new writes use the canonical current shape.
- Old readers need to accept new writes only when coexistence, independent component rollout, or rollback makes that direction reachable.
- New clients talking to old servers must capability-negotiate or degrade safely instead of assuming the new contract.
- Old clients talking to new servers retain released behavior for ordinary compatible changes and for every operation the new server can still execute safely. A major incompatible server change may require a newer client for the affected operation, but that support boundary is an explicit developer/product decision—not an agent-selected default.
- Persisted-state changes consider both old-writer → new-reader and, when rollback/coexistence is supported, new-writer → old-reader.
- Prefer operation-scoped graceful degradation over connection-wide rejection: admit the old client, keep unaffected reads and writes available, and return a typed upgrade requirement only when the requested operation cannot be performed safely. Reject the whole connection only when no authenticated operation can be made safe.
- For an incompatible transition, prefer prepare/expand → activate/migrate → contract when mixed-version coexistence or rollback is an approved requirement. Do not assume that old clients must read new writes merely because the server is self-hosted.

Before adding dual writers, parallel persisted formats, rollout modes, operator flags, socket-drain protocols, or a mandatory client floor, compare their lifetime cost with the actual user behavior required. If preserving old-client/new-server behavior for a major change would require substantial machinery, stop and obtain an explicit developer/product decision among: operation-scoped degradation, a documented client update requirement, or the heavier compatibility transition. An agent must not silently choose either forced upgrades or heavy compatibility machinery. This exception is for genuinely incompatible, high-cost transitions; routine server changes must remain compatible and must not manufacture client-update requirements.

### Subscription-login management (CLI 0.3.42, app 0.3.57)

- `AccountSettings.connectedServicesManagementV1` is additive; settings readers keep unknown keys
  (passthrough), so older apps preserve it. Older CLIs ignore it and would still refresh and read
  subscription logins, which is why launches require every known machine on 0.3.42+.
- `oauth.raw.credentialOrigin` rides in the existing free-form `raw`; older writers drop it on their
  next write, turning the login into "reconnect required" for new daemons (no token is lost).
- Persisted credential health keeps the released failure-kind enum: the daemon-local
  `credential_origin_unverified` category is stored as `unknown` with `needs_reauth`.
- `daemon.connectedServices.loginUse` is new: older daemons answer method-not-found, which the app
  treats as unconfirmed (delete refused). `daemon.connectedService.import` was removed: older apps get
  method-not-found from new daemons.
- Refusals added later in 0.3.42 (`shared_pool_home` at launch and at an account switch,
  `refresh_owner_unavailable` on a daemon running without connected-service refresh, the
  recovery-credit code `connected_service_quota_recovery_credit_not_managing_machine`, an enrollment
  whose provider did not name the account) travel in the existing spawn-error, switch-error and
  quota error-code strings and in the store error message; apps show the message or their generic
  failure.
- Apps of this release never queue `connectedServicesManagementV1`: they change it with one read and one
  compare-and-set write, and drop a queued value. Older apps do not write the setting at all.
- The Codex home's projection marker (`.happier-auth-projection.json`, machine-local) may carry an
  optional `uploading` list of fingerprints next to `fingerprint`; readers that know only `fingerprint`
  ignore it.

### Usage refresh on the managing machine (after CLI 0.3.42, app 0.3.57)

- `daemon.connectedServiceQuota.refresh` is a new machine RPC. A newer app talking to an older CLI
  gets no usable answer and leaves the refresh to the request it stored on the relay, which that
  CLI's next regular round serves, as before.
- An older app keeps storing that request against a newer CLI. The relay only forwards the RPC.

### Gemini usage (after CLI 0.3.44, app 0.3.59)

- `daemon.agyAccountUsage.read` is a new machine RPC. A newer app talking to an older CLI gets no
  usable answer and shows that machine as unavailable. An older app never calls it.
- A session started before a CLI update keeps its old follower and reports nothing until it is
  reopened. A newer session talking to an older daemon gets an error, logs it and carries on.

### Adding accounts from the app (after CLI 0.3.45, app 0.3.61)

- `daemon.agyAccountLogin` is a new machine RPC. A newer app offers "add Gemini" only for Linux
  machines whose agy usage answers; an older CLI there has no handler, and the app says the machine
  could not be reached or runs an old CLI. An older app never calls it.
- The desktop's browser sign-in for Claude and Codex is a new hsetup task kind,
  `connectedServices.oauthCallback.v1`. The app and its hsetup ship together in one desktop build, so
  no other pairing exists. The code it catches goes through the relay's existing OAuth exchange.

### Signing Gemini logins in again and removing them (CLI 0.3.49, app 0.3.66)

- `daemon.agyAccountLogin` gains a `remove` action and the submit answer an optional `replaced`, and
  two error codes (`account_is_main_login`, `login_not_removable`). An older CLI refuses `remove` as
  `invalid_parameters`, which the app shows as a failed removal asking for a CLI update; an older app
  ignores `replaced` and shows an unknown code as a failed sign-in.

### Choosing and moving agy logins (UA2 and UA3)

- New local daemon control routes `POST /agy-account/launch` and `POST /agy-account/session`, used only
  between a runner and the daemon of one machine. A newer runner whose daemon is older gets an error: it
  starts agy on the default login, logs once, and never moves the session. An older runner never calls
  them; its usage reports name no login and the daemon files them under the default login.
- The usage report gains optional `accountId`, `runnerKey` and `childEpoch`, and the stored meters one more
  id (`gemini-argon-wtu-weekly`); an older reader of the stored file or of the machine RPC ignores a meter
  it does not know only if it filters by id, so the app lists it only from the release that knows it.
- Session metadata gains optional `agyAccountId` and `agyAccountSwitchV1`; an older app ignores both and an
  older CLI never writes them. The session RPC `agy.accountSwitch.confirm` is registered by the new runner
  only; an older runner has no handler, and the app shows that the machine needs the update.

### Every agy login equal (2026-11-28)

- The agy usage read answer gains optional `canAddLogins`, and each `AgyAccountUsageV1` entry gains optional
  `accountEntry` (instance UUID) and integer `priority` (stored per login in `.agy-accounts-meta/<id>.json` with a
  unique `loginUid` and directory-entry `dev:ino`, `priority` omitted when `0`; set via `daemon.agyAccountLogin`
  `set_priority`). An older app ignores these fields and offers "add Gemini" only on a machine that lists a login;
  the priority editor is offered only when the CLI reports `canAddLogins`, and an older CLI fails closed
  (`invalid_parameters`) if sent `set_priority`, while leaving `.agy-accounts-meta/<id>.json` files untouched on
  rollback. Because each login mints a fresh `loginUid` and checks `dev:ino`, removing an adopted link by hand during
  a rollback never passes its priority or stored quota to a later login of the same name.
- The switch reason gains `removed` (`AgyAccountSwitchRequestV1`, `AgyAccountSwitchStateV1`). Runners do not
  validate the daemon's answers, so a runner started before the update still moves its session when the target
  starts (if that replacement target fails to start in a pre-update runner, the pre-update runner still falls back
  to its original source login until the session is restarted on the updated CLI); an older app does not parse a
  banner state with the new reason and shows no banner for it.
- The launch choice may answer `ok: false` (`no_usable_login`, `namespace_unavailable`) once the real home
  has joined the logins, and an updated runner also refuses a `default` launch choice from a rolled-back daemon while
  `.home-adopted` is present. A runner started before the update asks again only after a sign-in screen and
  then falls back to the real home's login, as it always did.
- `agy-accounts/.home-adopted` and the link it goes with stay on disk. An older CLI ignores the marker and
  lists the real home's login next to the link (the same Google account twice): a rollback removes the
  link and the marker by hand.

### Per-session account assignment and priority-first auto-allocation for Gemini, Codex, and Claude (2026-11-29 / 2026-12-02)

- Session spawn/resume payloads and session metadata gain optional `agyAccountAssignmentV1`,
  `terminalAccountAssignmentV1`, and `terminalAccountSwitchV1`, plus `reason: 'manual' | 'priority'`,
  `waitingFor: 'limit_dialog'`, `failure: 'no_usable_account'`, and `handledAssignedAtMs` on banner states.
  `AccountSettings` gains optional `connectedServicesProfilePriorityByKey` (sparse map of `serviceId/profileId` to
  non-zero safe integer priority; malformed or zero entries are stripped on parse while preserving valid entries).
  Older apps ignore unknown metadata keys, unknown `AccountSettings` fields, and unparsed banner variants; older CLIs
  ignore unknown spawn fields and `connectedServicesProfilePriorityByKey` (`default 0`) while continuing automatic
  selection.
- New session RPCs `agy.accountSwitch.assign`, `terminal.accountSwitch.assign`, and
  `terminal.accountSwitch.confirm` are registered by updated native-terminal runners, and the local daemon
  control server adds `POST /terminal-account/session` between a machine's own runner and daemon. When the
  app sends an assign or confirm RPC to an older active runner, `RPC_METHOD_NOT_FOUND` surfaces an update
  prompt; when a session is stopped (`RPC_METHOD_NOT_AVAILABLE`), the app writes the assignment directly to
  session metadata (`agyAccountAssignmentV1` / `terminalAccountAssignmentV1` + monotonic
  `connectedServicesUpdatedAt`) so the next reopen applies it.
- User-defined Gemini (`agy`) account remarks are stored in `AccountSettings.connectedServicesProfileLabelByKey`
  under `agy/<encodeURIComponent(machineId + ':' + accountEntry)>` (or `machineId:accountId` only when `accountEntry`
  is absent, such as an unadopted `default` login), without falling back to the slot key once `accountEntry` is present.
  Older CLIs require no update because remarks are UI-only; if an unadopted `default` login is later adopted into an
  entry-backed login by the daemon, any remark set before adoption must be re-entered on the adopted card.

### The first project map, written in the app (after CLI 0.3.81, app 0.3.95)

- `daemon.projectMap.generation.start`, `.get` and `.stop` are new machine RPCs. An older CLI has no handler, so the
  relay answers `RPC_METHOD_NOT_AVAILABLE`; for a machine that is online the page then asks to update it. An older app
  never calls them and keeps opening a session with a request it writes itself.
- The error code of a generation is an open string to the app: one it does not know reads as a failure without a
  reason of its own.
- The file and its format are unchanged.

### The project map follows its project (after CLI 0.3.82, app 0.3.97)

- `daemon.projectMap.update.get` and `.taken` are new machine RPCs. For a machine with an older CLI the page says that it
  has to be updated; the map can be used as before. An older app never calls them.
- `scm.log.list` takes an optional `since` and then answers with `changes`. An older CLI ignores the field and answers
  without `changes`. That is what a computer that shares a folder can still be: the project is then compared by the
  names in its folders until that computer is updated.
- The account setting `projectMapAutoUpdate` is new. An older app keeps it as an unknown key.

### Every session is its agent's terminal (after CLI 0.3.83)

- The daemon starts every session as the agent's own terminal. It still accepts `nativeTerminal` in a spawn request
  and ignores it; clients keep sending `true`, because a daemon up to 0.3.83 starts a chat without it.
- These machine RPCs have no handler any more: `SESSION_CONTINUE_WITH_REPLAY`, `SESSION_AGENT_TRANSITION`,
  `SESSION_CONTINUATION_INSPECT`, its batch form and `SESSION_AGENT_TRANSITION_BRIEF_PREVIEW`. The app has no screen
  left that calls them; an old one that does gets `RPC_METHOD_NOT_AVAILABLE`. A start that names another session's messages
  (`sourceContext`), and a fork where the agent has none of its own, are refused with a sentence that says so.
- The daemon no longer publishes `daemonPendingSessionActivationSupported`: a message that waits in the queue of a
  stopped session does not open it. Without the flag an app reopens the session itself, as with a daemon that never
  had it.
- A chat an older version started keeps running after the update, on that version's own files. It can be stopped,
  attached to and, in the app, reopened as a terminal; metadata, attachment records and queued messages it wrote are
  still read ([CLI architecture](cli-architecture.md#sessions-an-older-version-started)). Readers tell the two kinds apart
  by `nativeTerminal` in the session's metadata, so a runner that reopens a session writes it before the session counts
  as running, and does not run it when the relay does not take it (`initializeBackendRunSession`).
- Going back to 0.3.82 or 0.3.83 needs nothing: what the newer version starts is what those versions know as a
  terminal session.

### Reasons and pushes in the reader's language (after CLI 0.3.84, app 0.3.99)

- An answer of the daemon that refuses something can carry `failureReason` (`{ code, params? }`,
  `packages/protocol/src/failureReason.ts`): files, source control, shared folders, terminals, MCP detection,
  capabilities and session starts, which keep it in `errorDetail` as the new kind `failure_reason`. The English
  sentence beside it stays: an older app reads that and ignores the rest, and the command line prints it.
- The app says a code it knows in its own language. For one it does not know, and for an older CLI, which sends none,
  it shows the sentence below its own “what failed”.
- A fork and the prompt files have answers that refuse unknown fields (`.strict()`), so theirs carry no code.
- The daemon writes pushes and webhook texts in the account's `preferredLanguage`. While that follows the device, it
  takes `pushDeviceLanguage`, a new account setting the phone writes when it registers for pushes; the phone that
  registered last decides. An older app keeps the setting as an unknown key; an older CLI writes English as before.
  Without either setting (only older apps) the pushes are English.
- `desktop_set_tray_state` takes `labels.appMenu`. The desktop app ships both sides; a missing word is English.

### Defaults of a new installation (after CLI 0.3.87, app 0.4.4)

What changes for a relay or computer that never set these variables:

- `AUTH_ANONYMOUS_SIGNUP_ENABLED` unset used to let anyone create an account. Now it does only until the relay has its
  first one, so a relay in use stops taking new accounts with the update; the existing ones sign in as before. `true`
  keeps it open. A refused sign-up gets the known `signup-disabled`, and `/v1/features` reports the answer of the moment,
  so older apps hide the button.
- `METRICS_ENABLED` unset used to open the metrics port. Now only `true` does. A worker-only process, which answers its
  probes there, needs it.
- `PIGGERCODE_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED` unset used to open a port for direct transfers between
  computers. Now only `1` does. A computer without the port publishes no address for it, and the other one sends through
  the relay, as it did before to a computer it could not reach.
- Sessions get the network proxy variables of the process that starts them; they used to be removed.
- The published relay package carries SQLite only. An installation that is set to another database is refused before
  anything is changed ([deployment](deployment.md#other-databases-and-several-relay-processes)).

### Unused parts removed (after CLI 0.3.87, app 0.4.4)

The clean-up before the project went public took out code nothing reached any more. The wire format did not change:
every event and method of the protocol stays, also those only an older version still uses. What older versions left
behind:

- **Account settings the app no longer knows** (`voice`, `analyticsOptOut`, `crashReportsOptOut` and others) stay in the
  account's data unchanged. The app copies a key it does not know through, so an older app on the same account keeps its
  value.
- **A saved relay with the source `stack-env`** (written by the original's development tool) is still read.
- **Entries in the app's local storage** for payments, message pins, the old input box and generated avatars are not read
  any more. The browser drops the avatars at the next start; the others are small and harmless.
- **Session metadata of older command lines**: the activity headlines (`sessionAgentActivityHeadlineV1`,
  `sessionWorkflowActivityHeadlineV1`) stay in the session, but nothing reads or writes them any more. The daemon still
  reads `connectedServiceRestartIntent` in a session marker an older one left.
- **`/restart` of the background service** stays: an older command line calls it.
- **The status of a conversation found on a computer** names no process any more that could be stopped for it:
  `canForceStop` is always false and `trustedPid` is left out. The field stays because older apps expect it; none stopped
  a session by it since the chat view was removed.
- **Environment variables** `PIGGERCODE_STACK_*`, `HAPPY_STACK*`, `EXPO_PUBLIC_HAPPY_SERVER_CONTEXT`,
  `PIGGERCODE_EXPERIMENTAL` and `PIGGERCODE_STARTUP_TRANSCRIPT_CATCH_UP_SEQ_REWIND` have no effect any more.

### Settings without effect removed, others repaired (after CLI 0.3.87, app 0.4.4)

Many settings, pages and shortcuts still belonged to the removed chat view. They are gone from the app, and what was
left without effect by mistake works again:

- **Stored values of removed settings stay** in the account: how the chat showed messages, thinking and tools, when it
  sent and queued, replay and reopening, eighteen Claude options, where a conversation is stored,
  `scmIncludeCoAuthoredBy` and others. An older app on the same account keeps using them. The app no longer brings their
  older forms up to date. The CLI still reads two of them, `codingPromptBehaviorV1` and
  `executionRunsNotifyParentOnCompletionDefault`.
- **Stored feature switches** `automations`, `execution.runs`, `channelBridges`, `attachments.uploads` and
  `zen.navigation` are ignored: these count as on.
- **The subagent limit and the text sent after a quota reset** (`sessionSubagentLimit`, `usageLimitRecoverySettingsV1`)
  reach sessions in the terminal. This is the CLI's part; an older one ignores both there.
- **A Codex conversation can be reopened whatever `codexBackendMode` says.** An older CLI refuses it for `mcp`.
- **Approval requests** can be answered again: the app's inbox shows what would run, `piggercode session approve` and
  `session reject` answer. A request of an older CLI is answered the same way, on a computer with a current one.
- **Action settings**: stored placements (`enabledPlacements`, `disabledPlacements`) stay, but the page no longer shows
  them. An older app still obeys them.
- **Draft comments on code** marked `includeInPrompt: false` by an older app are copied like the others.
- **A stored draft of a new session** may hold a storage choice of an older app; it is ignored.
- **The old to-do list** (`todo.*` in the account's key-value store) is not loaded any more. The change kind `kv` stays
  known, so the app does not take it for a gap.
- **The terminal of new sessions** is always tmux: PiggerCode's own, or one the user names, for the account
  (`sessionTerminalHost`: `none` or `tmux`) or for one machine (`useTmux` in `sessionTmuxByMachineId`).
  `terminalSettings.ts` in the app owns the choice. Older apps read `sessionUseTmux` as well, so the app writes both. They
  also offered Zellij and Herdr, but the daemon ran those sessions in its own tmux: both values are read as `none`, and
  `sessionTerminalHostByMachineId` is no longer read, because each of its entries has a `useTmux: false` beside it.
- **The choices for Windows** (`sessionWindowsRemoteSessionLaunchMode`, `sessionWindowsTerminalWindowName`, the choice in
  a stored draft and the one kept with a machine) are gone from the app: no daemon acted on them. The CLI still accepts
  the fields in a start request. Renaming a machine drops the choice kept with it.
- **Stored shortcuts** of removed commands stay and do nothing.
- **The CLI's environment variables** `PIGGERCODE_SCM_INCLUDE_CO_AUTHORED_BY`,
  `PIGGERCODE_FEATURE_CLAUDE_UNIFIED_TUI_RUNTIME_CONTROL__ENABLED`, and the `PIGGERCODE_FEATURE_CHANNEL_BRIDGES…` ones
  have no effect. The relay still reads the latter for the feature list it sends to older apps.

### Logins, and runs that only look (after CLI 0.3.87, app 0.4.4)

Decided on the computer that runs the agent: one with an older CLI behaves as before until it is updated.

- **An account's login goes only to its own provider.** Sessions, background runs and the model list used to follow an
  address in the computer's own environment, `settings.json` or `config.toml`. A relay's or gateway's key that is stored as
  an Anthropic API-key account now needs its address at the start, with `--env ANTHROPIC_BASE_URL=…`; without it the key
  goes to Anthropic, which refuses it. A Codex session on an OpenAI API-key account uses that key; it
  used to ignore it.
- **An Anthropic API-key account's folder keeps its `.claude.json`**, without the login fields. It used to be deleted at
  every start.
- **Runs that only look** (model reviews, the first map of a project, `piggercode session run start` with a read-only
  permission mode) are held to reading by the agent's own switches instead of by the user's settings
  ([how](cli-architecture.md#runs-that-only-look)). They have no external tools any more, and in a shared folder no search
  over SSH. An agent too old for one of these switches refuses to start, and the run ends with its message.
- **A folder nobody has trusted yet** no longer runs its own hooks, key helper or MCP servers in look-ups and background
  runs ([how](cli-architecture.md#folders-nobody-has-trusted-yet)). Trusting it in Claude Code, Codex or agy is enough.
- **The app no longer asks whether an agent is signed in on the computer itself**; since the accounts moved to PiggerCode
  that decided nothing. The CLI still answers older apps.

### Switching an account's encryption (after relay 0.3.94, app 0.4.4)

An account that holds provider logins could never be switched to readable storage: the app copied a field of the relay's
answer into a request that does not know it, and refused to send it. The request now names the revision of every login it
carries (`expectedCredentialRevision`), and the relay refuses the switch if one was renewed in the meantime, instead of
putting the older login back.

- **A relay up to 0.3.94 refuses this field** and changes nothing. With provider logins stored, the newer app then says
  that the relay may need an update, in both directions. The switch back to encrypted storage used to work there; it is
  refused on purpose, because such a relay cannot tell that a login changed. Accounts without logins switch as before.
- **An app up to 0.4.4 sends no revision.** A newer relay accepts its request as before, without the check, and does not
  carry over the organization of a Claude login, because nothing shows that the stored one belongs to the login in the
  request. The next renewal of the login fills it in.

### Features without effect removed (after CLI 0.3.88, relay 0.3.95, app 0.4.5)

The settings pages for MCP servers, for the local memory search and for usage are gone, with their commands, machine
calls and relay routes, and so is the voice conversation of the command line. No session was ever given the servers of
the first page, the second and the third only knew conversations of the removed chat view, and nothing could start a
voice conversation any more. The plan limits under “Accounts & usage” are something else and stay.

- **The MCP servers in the account's settings** (`mcpServersSettingsV1`) are ignored. The relay keeps the value,
  including stored environment variables and headers, and older apps and CLIs keep using it. App 0.4.6 loses it
  when it switches the account's encryption. Someone who wants it gone deletes the servers in an older app before
  updating. The servers in an agent's own files are not affected, and `piggercode mcp serve` stays.
- **A choice of MCP servers** (`mcpSelection`) in an automation template, a stored draft of a new session or a request
  waiting for approval is ignored, and so is `allowMcpSelectionOverride` in the rules for sessions that agents start.
  The rest of each still applies.
- **The index of the memory search** (`servers/<server id>/memory` in PiggerCode's home folder) and its downloaded
  models are no longer read. They can be deleted by hand. `memory.search` in the stored feature switches is ignored.
- **The records an older CLI writes for it** (namespace `memory` on `/v2/sessions/:sessionId/system-records`) are still
  accepted by the relay, and rows of an old index in a conversation stay hidden.
- **An older app shows an error on these pages** when the computer has a newer CLI. An older CLI keeps working with a
  newer app.
- **Usage reports**: the command line sends no `usage-report`, and the relay ignores those of an older one. The routes
  `/v1/usage/query` and `/v2/usage-reports` are gone, so the usage page of an older app says that it cannot load. The app
  still takes the `usage` events an older relay passes on, and does nothing with them.
- **The relay's voice routes** (`/v1/voice/*`) are gone, and `/v1/features` no longer names `voice`. An older app takes a
  missing entry for “off”.
- **Purposes of a background run**: `review`, `plan` and `delegate` can be started. `voice_agent` and `memory_hints`, and
  the resume handle `voice_agent_sessions.v1`, can only be read: a run an older version left is still listed, but a start,
  or a message that would resume it, is refused before any program starts. A start that still names a field only a voice
  conversation used works, without that field.
- **Reading an answer in pieces** (`execution.run.stream.*`, `execution.run.userTranscript.commit.v1` and
  `piggercode session run stream-…`) was for voice alone. The methods have no handler any more.
- **Six actions are gone**: `review.engines.list`, `session.target.primary.set`, `session.target.tracked.set`,
  `voice_agent.start`, `ui.voice_global.reset` and `ui.voice_agent.teleport`. An approval request for one of them keeps
  its place in the inbox under its id. It can be rejected; approving it runs nothing and stores why
  (`action_unavailable`).
- **Action settings** that name a voice surface or the voice panel keep everything else. When the settings are saved
  again, the voice part is left out; an older version then sees voice at its default.
- **Stored data stays**: the relay keeps the tables `UsageReport`, `VoiceSessionLease` and `VoiceConversation`, there is no
  migration, and going back to an older version needs nothing. Feature switches named `usage.reporting` or `voice` and the
  account setting `voice` are ignored.
- **Environment variables without effect**: on the relay `PIGGERCODE_FEATURE_VOICE__*`, `VOICE_*`, `ELEVENLABS_*` and
  `REVENUECAT_*`; for the command line `PIGGERCODE_FEATURE_VOICE__ENABLED`, `PIGGERCODE_VOICE_AGENT_RESPONSE_TIMEOUT_MS`,
  `PIGGERCODE_REPLAY_MAX_SEED_CHARS`, `PIGGERCODE_REPLAY_SEED_CANDIDATE_LIMIT` and `PIGGERCODE_REPLAY_SEED_MIN_CHARS`.

### Runs that only look: search in shared folders, Codex's own file rules (after CLI 0.3.88)

- **The search** ([how](cli-architecture.md#runs-that-only-look)) needs this version on both sides, the computer that
  runs the agent and the one that shares the folder. An older one does not know `sharedFolder.search` and answers like a
  computer that is asleep; the agent is told that, and reads single files as before. Going back needs nothing.
- **Codex goes by the user's own file rules in these runs too.** CLI 0.3.88 gave them a permission profile of its own
  without the `deny` entries of the user's default profile, so a run could read files the user had forbidden.

### Launch profiles and Difftastic removed (after CLI 0.3.89, relay 0.3.96, app 0.4.6)

A launch profile was a set of environment variables for new sessions, kept in the account together with its keys. The
setting that switched it on was off by default. Its pages “Profiles” and “Secrets” are gone, and so are the choice in a new
session, `piggercode profiles`, and `--profile` and `--launch-profile` of `piggercode session create`, which are refused
in words. The key and the address of a service belong into a
[third-party account](claude-feature-matrix.md#third-party-accounts), other variables into
`piggercode session create --env`. `piggercode connect <target> --profile <id>` names an account and stays.

- **The account's settings** `useProfiles`, `profiles`, `lastUsedProfile`, `profileEnabledById`, `favoriteProfiles`,
  `secrets` and `secretBindingsByProfileId` are not read any more. The relay keeps them, with the keys sealed or readable
  as the account stores its data, and older apps and CLIs keep using them. The app carries them along where it writes the
  whole document, which is when it switches the account's encryption, and it still sends a change to them that was waiting
  on the device when the app was updated (`retiredLaunchProfileSettings.ts`). Someone who wants them gone deletes the
  profiles and keys in an older app before updating. Only how the wizard showed its list of profiles (`profiles` in
  `newSessionWizardSectionPresentationV1`) is dropped when that setting is written again.
- **A start that names a profile** (`profileId` in `session.spawn_new`, in an automation or in a request waiting for
  approval) runs without it. Environment variables sent or stored beside it are used as before, so an older app and its
  automations keep starting sessions with the profile's variables. A profile chosen in a stored draft is dropped.
- **`preview-env`** is answered for older apps only, and only with which variables are set on the computer: `***` stands
  where a value was (`previewEnv.ts`). An older app asks before it starts a profile, so a required key can still come from
  the computer's own environment, and a required setting that is missing there still stops the start. A variable that is
  set to nothing counts as missing now.
- **Sessions keep the `profileId` they were recorded with**, and nothing reads it. A profile's own choice of the
  PiggerCode instructions for the agent (`codingPromptBehaviorV1`) no longer applies; the account's does.
- **`allowProfileOverride`** in the rules for sessions that agents start is ignored, and the other rules still apply. It is
  left out when the rules are saved again; an older version then sees it at its default, which is “allowed”.
- **Two actions are gone**: `sessions.spawn.profiles.list` and `sessions.spawn.profiles.available`.
- **Difftastic** is no longer among the programs of a computer. Its package was never published, and nothing in the app
  used it. A stored installation rule for it is kept and ignored. An older app still lists it for a computer with a newer
  CLI and cannot tell its state or install it.
- **Going back** to an older version needs nothing; there is no migration.

### Connected-service reader support in 0.2 development

Connected services form a closed enum that released readers validate strictly.
The adapters below let a new service be added without breaking those readers.
`RELEASED_CONNECTED_SERVICE_IDS` is what those readers know. The one service
outside it is `anthropic-compatible`, the third-party accounts of Claude.

`packages/protocol/src/connect/connectedServiceReaderSupport.ts` owns the
recognized-service policy. Authenticated HTTP requests advertise reader support
with the `happierConnectedServices` query, and sockets use `connectedServiceIds`
in their auth payload. Missing or malformed declarations retain the released
service set. This avoids adding a cross-origin request header that old relays
cannot accept.

Outward profile projection filters profiles/groups and credential revisions
together. Session-detail/list/turn and socket projections omit unsupported
optional service/quota references from runtime issues while retaining generic
failure, retry/reset and status facts. Stored identity is unchanged. Encrypted
transcript records and recovery metadata retain their existing per-record
degradation on older clients; the server cannot rewrite encrypted content.

New-service authoring requires the server's typed `supportedServiceIds` operation
declaration. Session launch separately requires the selected daemon's real
materialization support, for the account in the bindings and for one that only
the terminal assignment names. Current clients reject unsupported operations before
effects, preserving existing services. Deploy server admission/projections before enabling
new-service authoring; this is an operation-scoped transition, not a fleet-wide
upgrade requirement.

The settings owner in `account/settings/connectedServicesSettings.ts` splits
saved defaults into disjoint service subsets: released services remain in
`connectedServicesDefaultAuthByAgentIdV1`; additional services use
`connectedServicesAdditionalDefaultAuthByAgentIdV2`. One reader/writer presents
the combined defaults. A service outside the released set is `connected` in a binding set or absent,
never a `native` placeholder: released readers refuse a whole set that names a
service they do not know. New bindings must not be inserted into the released map,
whose old parser would discard unrelated defaults too, nor into the former
`connectedServicesAdditionalDefaultAuthByAgentIdV1`: CLI 0.3.88 and app 0.4.5
refuse the account's whole settings over a service there that they do not know.
They pass over V2 as an unknown key, and V2 itself leaves out a service its
reader does not know. An older local CLI therefore sees no default for that
agent and chooses an account automatically.
Fetched settings that reject the canonical schema refuse launch defaulting;
they do not fall back to cached or native authentication. Ordinary network
failures retain the existing account-settings cache policy.

Remove these outward/default-carrier adapters when the supported closed-enum
readers retire, consolidating at their existing owners.

### Quota recovery details (0.2 development)

Reset availability remains in the existing strict recovery-credit inventory.
Optional `recoveryCreditDetails` supplies quantities, applicability and display
reasons by provider credit id; these facts do not authorize redemption.

The inspected UI/server 0.2.16 and CLI 0.2.15 readers at
`22ac8263cfdbcdb845441b9044ff18199cf7652e` reject extra fields inside the strict
Provider Account Usage body. The canonical supplemental-facet splitter therefore
extracts both subscription facts and recovery details before writing that body.
Encrypted details use the existing account-scoped sealing owner and travel beside
the base ciphertext. The released non-strict sealed envelope ignores this optional
facet, retaining ordinary usage and the original recovery-credit shape.

Plain V3 writes place details in outer metadata only when the server explicitly
advertises `connectedServices.quotaRecoveryCreditDetails`. Its canonical dependency
is `connectedServices.quotas`. A missing or malformed bit keeps the released plain
body and metadata shape; saved quantities and display reasons are then omitted.
The current server admits, persists and projects that facet through the existing
usage-record owner and refuses it when disabled. Subscription gating does not
erase independently supported recovery details. Tests use the exact released
strict body and sealed-envelope declarations, rather than reconstructed readers.

### Browser request headers and CORS

A new request header is both a wire-contract change and, for cross-origin web clients,
a browser CORS change. Before emitting one, verify the new client against the exact
supported predecessor relay: the browser's `Access-Control-Request-Headers` must be a
subset of that relay's `Access-Control-Allow-Headers`. Updating only the current server
allowlist cannot make a new browser client compatible with a relay that is already
deployed.

Prefer a CORS-safelisted request header, query/URL negotiation, or an existing typed
request body when those preserve the operation's semantics. If a custom request header
is necessary, emit it only when the peer has already advertised support, unless every
supported predecessor already allows it. Test the real `OPTIONS` preflight against a
provenance-pinned predecessor, including the exact requested header list. A custom
response header is a separate browser contract and must also appear in
`Access-Control-Expose-Headers` before browser code can read it.

### Self-hosted relay release checks

For stable releases, prioritize current UI, CLI, and daemon core flows against
the supported older self-hosted relay. Check the bounded reverse direction only
for core usability affected by the changed seam. Check released persisted state
against current readers/migrations, and current writers against old readers
only when rollback or coexistence makes that direction reachable.

## Proportionate matrix

List all affected reachable directions and mark each `required`, `unreachable`, or `unsupported` with a reason. Direct seam tests cover each required direction. End-to-end rows are selected by risk and real deployment order.

Do not run a full Cartesian UI × CLI × daemon × server matrix for an internal or unrelated change. Require broader combinations when a shared protocol, persistence shape, installer/service state, or rollout ordering actually couples those roles.

## Evidence and tests

- Prefer real released/predecessor artifacts, serializers, clients, or provenance-pinned golden vectors.
- A fixture reconstructed from current types is not evidence that the released reader/writer behaves that way.
- Use the smallest discriminating test for each material direction, then add risk-selected upgrade, coexistence, rollback, and state-continuity flows.
- Do not multiply shallow permutations. A new test must distinguish a plausible incompatibility, reader/writer mismatch, semantic change, or rollout failure.
- Record the exact tag/commit/artifact, component roles, direction, command, and result.

## Compatibility path lifecycle

Every retained compatibility path records:

- the released or prospective source shape it supports;
- its producer and consumer;
- whether it exists for upgrade, coexistence, rollback, or persisted historical data;
- the canonical owner it delegates to;
- its removal condition.

Remove the path when its support window has ended and evidence shows no supported reader, writer, or stored shape still requires it. Do not remove a released-data reader merely because current writers stopped producing that shape.

### Native reminder picker on older mobile binaries (0.2.15)

The UI 0.2.12 source at `a357c65536ba89669422977d6f7daf9aa0d17e73`
does not include `@react-native-community/datetimepicker`, but shares the manual
`0.2.7-native` OTA runtime with later UI sources that include it. An OTA update
cannot add that compiled native module to an already-installed app.

The native `SessionReminderPicker` adapter therefore checks the installed
capability before loading the SDK: the iOS native view, or all four Android
modules eagerly required by SDK 8.4.4. The reminder modal consumes that same
availability decision and omits unsupported picker buttons. Its existing manual
date/time fields and submission rules remain available; equipped binaries retain
their native picker. Web uses its existing JavaScript picker unchanged.

This is an older-native/new-JavaScript compatibility path, not delivery of new
native code through OTA. Remove the guard only when no supported binary eligible
for these updates can lack the SDK. Native renderer fixes and app-link entitlement
changes still require a native app build.

### Android file actions native runtime (development)

The development UI's Android Save As, Open With, and Share actions require the
compiled `HappierFileActions` Expo module. Released binaries on the
`0.2.7-native` OTA runtime do not include it. Non-publicdev lanes use the new
`0.2.8-native` runtime train for this native surface; publicdev continues to use
the existing Expo fingerprint policy. Publish a new native build before updates
for this train, and do not force this JavaScript bundle onto older native runtimes
using the maintenance override.

This changes the local Android handoff only. Encrypted workspace transfers and
their daemon-owned limits retain their existing wire contracts. Web and iOS
downloads keep their existing platform actions.

### Herdr terminal metadata (development)

The released stable UI `ui-web-v0.2.12` and preview
`ui-web-v0.2.12-preview.4` at
`a357c65536ba89669422977d6f7daf9aa0d17e73` reject `herdr` in both
`terminal.mode` and `terminal.requested`. That failure rejects the Session's
entire metadata, not just its terminal attachment.

`packages/protocol/src/sessionMetadata/terminalMetadata.ts` owns the development
wire projection: Herdr uses the released `plain` enum value with additive
`hostKind: 'herdr'` and, independently, `requestedHostKind: 'herdr'` for a Herdr
preference. The existing Herdr terminal identity and control-serviceability
fields are preserved. New readers normalize these wire selectors immediately
to the canonical `herdr` domain values and remove the recognized selectors;
later domain mutations cannot retain competing host choices. All Session
metadata write boundaries apply the same projection, before either plaintext
serialization or encryption. Machine metadata and message bodies are unaffected.

Older UIs retain core Session metadata and can preserve the additive fields when
editing metadata; they do not acquire Herdr-specific authoring or attachment
controls. Current UIs and CLIs retain those controls. A provenance-pinned
released-reader fixture covers current writes through old reads/edits back into
new readers. The projection may be removed only when UIs with these strict enums
are no longer supported; readers of persisted additive projections remain needed
while such Session metadata can still be encountered.

### Same-machine session handoff (development)

Same-machine session handoff extends the existing tracked handoff operation and target-path field; it adds no session identity, storage format or transport strategy. The v2 daemon capability response adds `sameMachineHandoff`. Admission requires that field to be exactly `true` for a local move and continues to accept older capability responses for cross-machine handoff. Local preparation reuses the source export through the existing direct-peer strategy without requiring a network transfer carrier.

Source start validates a distinct local destination before stopping the session. Once the target is committed, source cleanup preserves its v2 job and does not stop the resumed session on the same daemon. Cancellation addresses that shared job once through the existing abort owner. The v1 cleanup adapter remains available for source cleanup; it cannot mutate an uncommitted v2 target job.

### Existing-state session handoff (development)

The existing Start/Prepare handoff schemas accept optional `stateTransfer: 'existing'`. The public `session.handoff` CLI Action consumes the existing tracked source entry point, whose coordinator requires source and target daemons to advertise `existingState: true` through their v2 capability owner before source stop/export. The raw source handler independently checks target support before effects. Missing or older peer support refuses admission. Explicit `transfer` normalizes to omission on outgoing requests so default transfer retains its existing peer contract.

Existing-state preparation verifies the target's actual native session instead of publishing, receiving, or importing a provider bundle. Workspace transfer must be disabled. Claude requires a resolved transcript file; Codex requires its native index row and the indexed rollout file. The settings and the login of the account's folder on the target are prepared as at any start; its conversations and links stay as they are. The existing durable handoff records carry the selected mode through prepare/status/recovery, and the original target resume/confirm, binding, commit, and abort owners retain authority. A missing target session leaves the canonical source Machine binding intact; stopping the source remains recoverable through the same handoff lifecycle.

The CLI observes the shared Action Operations owner after its historical preparation receipt and reports success only at terminal handoff completion. A daemon restart can make that transient operation observation unavailable while the durable handoff recovery record remains. Inspect recovery before redelivery. This addition is development-only; an already-running predecessor daemon does not acquire support when its checkout changes.

The development picker exposes one default-on **Transfer session data** toggle for
cross-machine moves. Its Action adapter and delegated start preserve explicit `existing`;
that selection disables workspace transfer. Both peer capabilities must prove support
before the option can be turned off, and the shared Agent handoff policy must admit the
native-state mode. Source admission also requires the actual catalog resolver before it
stops the session. Missing target-native state is checked after that stop and produces
`existing_session_state_unavailable` through immediate and persisted prepare results and
launch-time revalidation. That refusal is
kept inline in the same picker, without retrying transfer automatically; turning the toggle
on and submitting again is a new explicit choice. Same-machine moves hide the toggle and
retain default transfer. The current 0.3 V3 capability is not a V2 compatibility proof.

### Direct-session import and takeover operations (development)

The released `cli-v0.2.14` and `cli-v0.2.14-preview.1` daemon at
`df8241c8b1068aa964ec7723000ff356ba3a00ef` executes
`daemon.directSessions.takeoverPersist` synchronously. Updated daemons retain that
method as a completion-waiting adapter to the shared daemon Action Operations
runner used by handoff, fork, and session creation. `takeoverPersist.start`
acknowledges admission with the shared operation snapshot. Direct takeover and
import admission share writer/auth/source checks and exclude competing requests
for the same linked session; repeat delivery joins the existing completion.
The runner owns both the early admission receipt and final completion for tracked
spawn, fork, handoff, and takeover requests. Reusing a request identity with changed
canonical input is rejected. Spawn admission uses the existing native nonce identity
(including trimmed padding) while preserving the forwarded nonce bytes. Handoff
does not keep a second admission receipt registry. These private changes add no
fields to the released operation snapshot.
The development-only `import.status` and `import.cancel` endpoints and dedicated
import operation store are removed. Status and Stop use the shared
`actionOperation.list.v1`, `actionOperation.get.v1`, and
`actionOperation.cancel.v1` methods.

Updated UIs start import through the asynchronous method and observe the daemon's
phase, message counts, cancellation eligibility, and terminal result through the
existing account-scoped Action Operations revision stream and connection-time
reconciliation. The footer and Activity read the same store; the footer does not
poll a separate import lifecycle. Reconciliation decisions use the newest shared
snapshot after merging transport responses: a delayed start acknowledgment or
status response cannot revive an older revision, hide a terminal refresh error,
or settle the pending send of a newer retry. A transport request deadline does not
set an import deadline. The existing transcript footer
also renders for empty imports and remains available through metadata conversion.
Observation retains the original daemon address until terminal refresh succeeds,
so conversion cannot strand a pending send; failed refresh remains recoverable
through the same Refresh action. If the start acknowledgement is
lost, the UI reconciles the shared operation by request identity without starting
a second import. A missing method on
an older daemon asks the user to update the daemon before starting work; it does
not fall back to the synchronous import path. Existing relay RPC routing requires
no server schema or persistence change.

Cancellation is cooperative during transcript reading and uploading. The current
page/media/upload effect may finish before cancellation settles; no next message
or runner startup follows. Accepted messages remain stored with the existing
stable import IDs, so retry deduplicates them. Cancellation becomes unavailable
when runner startup begins. Completion still requires the existing metadata
conversion. Operations follow the shared daemon-local retention and recovery
rules: reopening the session recovers status, while daemon restart loses the
operation record. An authoritative missing record marks status unavailable and
settles pending UI work without claiming completion. Retry uses a new request
identity and the existing importer IDs to preserve accepted history.

### Priority-pool primary recovery (development)

The group active-member mutation records its cause in the existing
`state.lastSwitchReason` and `state.lastSwitchAt` fields. Runtime-state refreshes
preserve recorded provenance. Manual selections, including older clients that
omit a cause, replace an automatic cause with `manual`; removing or disabling
the active member does the same when it selects a replacement.

With priority strategy and `autoRestorePrimaryWhenReset` enabled, the canonical
candidate selector can restore an eligible primary from fresh healthy quota
observed after an automatic limit fallback, even without a provider reset time
or surviving member failure marker. Explicit manual provenance prevents this
override. Older persisted groups without provenance retain the landed-reset
proof; missing evidence is not treated as an automatic fallback.

The CLI sends the optional `x-happier-connected-service-switch-reason` header,
leaving the strict V3 mutation body unchanged. The stable and preview server
readers at `server-v0.2.16` and `server-v0.2.16-preview.1`
(`22ac8263cfdbcdb845441b9044ff18199cf7652e`) ignore that header and still perform
the switch, but cannot record its new provenance. The missing-marker recovery
therefore requires an updated relay. Browser clients do not send this header.

### Account-pool quota-reset opt-in (development)

`autoUseQuotaResetsWhenExhausted` is optional in the V1 pool policy; absence means
false. Do not materialize a default in the wire schema. The `connectedServices.autoQuotaReset`
server feature bit negotiates authoring; older servers do not advertise it, so updated
clients do not offer the opt-in there.

Updated group readers send `Accept: application/json; happier-connected-service-auto-quota-reset=1`.
This uses a CORS-safelisted header so updated browsers can still reach older relays.
The existing V3 group-route response boundary omits only this field for readers without
that header. Policy PATCH remains a merge, so older clients can edit the fields they
understand without erasing the opt-in. This projection preserves the strict readers in
`cli-v0.2.11` and `server-v0.2.11` (commit `98ea8fb76733b1dd785d38c31360179cafa84824`);
it can be removed when those strict response readers are no longer supported.

### Model-entitlement pool disable opt-in (development)

`autoDisablePlanInvalidAccounts` is optional and absent means false. Updated V3
clients negotiate the field independently with the CORS-safe
`happierAutoDisablePlanInvalidAccounts=1` query parameter; the response boundary
omits it for older strict readers without disturbing the existing quota-reset
Accept negotiation. Writes require the corresponding server feature bit.

Only the exact Codex ChatGPT-account unsupported-model response becomes
model-scoped `plan_invalid` evidence. The daemon records a 24-hour per-model
exclusion and, when the pool opt-in is true, disables that member. Manual
re-enable clears the automatic-disable marker and runtime blockers. Generic
`plan_invalid` evidence does not persistently disable an account.

Updated V3 clients persist the marker and disabled flag together through the
member PATCH's optional `state` plus `expectedRuntimeStateRevision` fields. They
send that shape only after observing the negotiated opt-in; older clients never
author it, and ordinary member PATCH requests retain their predecessor shape.

The same response boundary masks the opt-in while its server feature or dependencies
are disabled, without changing the stored policy. Existing recovery reads therefore
observe automatic spending as disabled; re-enabling the feature restores the saved choice.

This is forward coexistence, not an old-server rollback guarantee. An older server's
persisted-policy parser rejects the new field and falls back to its complete default
policy. Do not roll back a database containing this opt-in to that reader without a
separately validated, authorized data reconciliation. No database rewrite is performed
by the response projection.

### Account-pool quota-limit selection (development)

`quotaLimitSelection` is optional in the V1 pool policy and absence means all
provider-reported allowances. Updated clients author it only when the server
advertises `connectedServices.poolQuotaLimitSelection`; `selected` always
contains at least one unique provider allowance ID, while `all` contains none.

Updated group readers send the CORS-safe
`happierPoolQuotaLimitSelection=1` query parameter. The existing V3
group response boundary omits the field for strict predecessor readers while
preserving the independently negotiated quota-reset and plan-disable fields.
When the field is absent in storage, a negotiated reader receives the explicit
`all` shape. Older-client PATCH operations remain merges and cannot erase a
stored selection.

`windowDurationMs` is an optional additive quota-meter fact. Updated readers use
it for presentation and expiry-first ranking; absence preserves eligibility semantics and older
readers safely ignore it. Pool-selected usage projection filters only meters and
preserves account-, subscription-, freshness-, and recovery-credit fields.

Provider rejection codes (for example Claude's `rate_limit`) are not allowance
IDs. When the provider does not identify the exhausted allowance, recovery keeps
that identity unknown and uses the existing account-level recovery policy; only
an explicit allowance identity can be excluded by the pool selection.

The existing V1 runtime-auth recovery event's `cancelled` carrier also contains
terminal policy outcomes. Its existing `reason` distinguishes explicit
cancellation from recovery that stopped without an automatic retry. Current
readers use the shared protocol interpretation; no new event enum or persisted
recovery state is introduced. Primary-session failures remain visible even when
independently owned background runs continue.

### Account-pool expiry-first strategy (development)

The canonical V1 policy defaults to `expiry_first` for newly created or absent
policies. Explicitly persisted `least_limited`, `priority`, and `manual` choices
remain unchanged. The daemon's existing candidate selector first prefers fresh
headroom above the pool's soft-switch threshold, then the earliest future reset
of its longest selected usage allowance or independently fresh, non-renewing
subscription end. Ties and candidates without adequate headroom use the existing
least-limited ranking and priority tie-break. Missing, stale, renewing, and passed
subscription dates provide no urgency; eligibility, current-account stickiness,
switch budgets, and hot-auth application are unchanged.

Updated group readers negotiate `happierPoolExpiryFirst=1`. The existing response
projection represents this strategy as `least_limited` for older strict readers;
it does not rewrite storage. Unrelated older-client patches preserve the stored
strategy, while an explicit strategy patch remains an intentional choice. Updated
UI clients offer the new choice only when `connectedServices.poolExpiryFirst` is
advertised; this bit controls authoring, not runtime selection. Older daemons
continue their supported least-limited behavior. As with the other development
policy extensions above, rollback to a server whose persisted-policy parser
rejects this enum is not a preservation guarantee.

### Session draft rollout

The current development UI stores browser draft repositories and pending-message outboxes in
IndexedDB, outside Web Storage's small synchronous quota. Native clients retain MMKV. Browser
startup prepares drafts before restoring Sync or rendering draft consumers; a failed preparation
uses the existing app recovery boundary rather than treating saved drafts as absent.

The draft repository writes a compact local v2 envelope and reads both v1 and v2. Equal base/local
documents and pending fields are stored once and reconstructed on read; independent conflict
values are retained. This does not change the synchronized draft document or server wire format.
Older UI binaries cannot read this local v2 representation.

Legacy browser values are removed only after their IndexedDB transaction commits. Migration
preserves conflicting copies and reports a failure instead of silently choosing one. Reload older
open tabs when updating the UI so they stop writing the retired Web Storage records. Concurrent
editing from an unupgraded tab during migration is not supported: old Web Storage writers cannot
participate in IndexedDB transactions. Browser
outbox operations await local transaction completion before reporting local custody; enqueue
acknowledgements cannot retire a concurrently recorded cancellation.

Draft autosaves retain failed writes in memory, expose the existing error status, and retry through
the repository's flush owner. Browser draft updates preserve unrelated replicas written by another
tab and reject conflicting changes to the same replica. IndexedDB still has browser/disk limits:
an error is not permission to discard drafts or pending messages, and unsaved in-memory edits must
be preserved before reloading. These device-local stores are not substitutes for server acknowledgement.

Synchronized Session drafts are negotiated through the `sessions.drafts` server feature bit. A new
client fails closed when that bit or the typed routes are unavailable and retains the incumbent
local-only behavior; it does not send draft records through generic Account KV routes. A capable
server reserves the draft KV prefix so old generic-KV clients cannot read or overwrite typed draft
rows.

The first capable client imports the retired local existing-Session text/semantic stores and the
singleton new-Session draft into the canonical draft repository. It removes each legacy value only
after the corresponding canonical record is durably acknowledged, so an interrupted import remains
recoverable. The legacy readers are migration adapters, not parallel writers, and may be removed
when supported persisted local state no longer requires them.

During supported 0.2/0.3 coexistence, the draft authoring map remains closed except for explicitly
enumerated compatibility keys. The 0.2 reader accepts and preserves the 0.3 `executionTarget`,
`organizationPlacement`, `agentTarget`, `modelSelection`, and `runtimeDescriptorV1` fields but does
not treat them as 0.2 execution authority. The 0.3 reader validates and preserves the published 0.2
`machineId`, `serverId`, `agentId`, `backendTarget`, `modelId`, and `codexBackendMode` fields; its UI
projects only exact safe equivalents into canonical execution, Agent, and native-model selections.
Canonical 0.3 fields, including explicit clears, win over predecessor values, and each version's
writers continue to emit only their native catalog. Remove these reader bridges only after
0.2/0.3 coexistence and persisted drafts from the other catalog are no longer supported inputs.

Draft documents preserve unknown extension fields as JSON. This lets a client without a newer
composer contribution edit fields it understands without deleting newer semantic data; it does not
authorize that client to execute the unknown contribution. Raw files, handles, secrets, and other
device-only state remain outside the compatibility shape.

### Request notification previews (development)

`requestIncludeMessageText` extends the existing account notification preferences and
notification-channel objects. Remote readers default a missing field to true;
an explicit false omits request content. The device-local preview setting
is independent of account writeback and defaults to true. No session, permission
response, or webhook payload shape changes: richer text uses the existing body and
`request.toolDetails`, and disabling previews omits details from both.

The released `ui-mobile-v0.2.11` and `ui-web-v0.2.11-preview.186` readers at
`98ea8fb76733b1dd785d38c31360179cafa84824` strip unknown nested notification fields.
Their notification editor rebuilds both preference objects, and raw settings
writeback replaces those objects rather than merging their members. An old-client
edit can therefore erase this flag. The user-selected default is to show previews, so losing an explicit
opt-out restores previews; users can disable them again from an updated client. Older CLI senders ignore
the flag and retain their existing reduced hints. There is no new server operation,
migration, duplicate settings owner, or client-update requirement.

## Migration history

Migration source has a stricter authoring boundary than ordinary internal code:

- A migration is **local-only** while it has not shipped in a supported stable or preview artifact. Local-only migrations may be edited, renamed, consolidated, or removed before publication.
- Once a migration ships in a supported stable or preview artifact, its name and bytes are immutable. Correct later behavior with a new append-only migration; do not rewrite, rename, or delete the released migration.
- Shared development branches and `*-dev.*` artifacts are evidence that a development database may need explicit reconciliation, but they do not create a lasting product compatibility obligation. Before the next supported release, their migration source may be corrected or consolidated in place when the final transition is still unreleased.

Before publishing a feature, consolidate local-only migration churn into the smallest clear transition from the published schema to the intended final schema. Do not retain add-then-drop columns, temporary tables, renamed draft identities, checksum aliases, or corrective migrations solely because a developer database applied an earlier draft. Retain multiple migrations only when each step serves a real rollout, backfill, transaction, provider, or mixed-version requirement.

If a persistent development database applied a local-only draft that is later rewritten:

1. back up or snapshot the database;
2. compare its actual schema and migration ledger with the published baseline and intended final schema;
3. prepare a database-specific, reviewable reconciliation procedure;
4. obtain explicit approval before mutating a database that contains retained user or development data;
5. verify the reconciled schema and ledger against the canonical migration set.

The migration edit and its retained-development reconciliation are one work unit. Compare the complete physical schema—not only columns, but also indexes, constraints, and foreign keys—and test the procedure on a current backup or clone after the final migration edit. Any later edit to the migration invalidates earlier checksum/ledger reconciliation evidence and requires the procedure and proof to be refreshed before handoff.

That reconciliation is an operator/development action, not a shipped compatibility path. Do not add runtime checksum exceptions, migration-name aliases, duplicate no-op migrations, or automatic ledger repair merely to preserve unpublished development history.

Keep PostgreSQL, SQLite, and MySQL migrations aligned by intent. Before publication, validate both a clean migration from the published baseline and the approved reconciliation path for any retained development database. After publication, preserve the exact migration history and test upgrades append-only.

### Unistyles native bindings (development)

The development UI upgrades Unistyles from 3.2.4 to 3.5.3 and Nitro Modules
from 0.35.6 to 0.37.1. Non-publicdev lanes use the new `0.2.9-native`
runtime train, so this JavaScript cannot be delivered to binaries containing
the previous bindings on `0.2.8-native`. Publicdev retains Expo's fingerprint
policy. Rebuild the native development client after installing these dependencies;
a Metro reload alone cannot update the native bindings. Publish the matching
native build before publishing an OTA update for this train.
React Native's CocoaPods post-install owner marks glog's namespace-fragment
headers textual, so Swift can import Nitro's public Fabric headers without
Clang attempting a submodule import inside `namespace google`.
