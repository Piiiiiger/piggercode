# CLI Architecture

This document describes the PiggerCode CLI (`apps/cli`) and its daemon. The CLI is both an interactive tool and a background session manager that keeps machine state in sync with the server.

## System overview

```mermaid
graph TB
    subgraph "PiggerCode CLI"
        Entry[src/index.ts]
        API[API Client]
        Daemon[Daemon Process]
        Agents[Agent Runners]
        Persist[Persistence]
    end

    subgraph "~/.piggercode"
        Settings[settings.json]
        AccessKey["servers/&lt;relay&gt;/access.key"]
        DaemonState["servers/&lt;relay&gt;/daemon.state.json"]
        Logs[logs/]
    end

    subgraph Server
        HTTP[HTTP API]
        Socket[Socket.IO]
    end

    Entry --> API
    Entry --> Daemon
    Entry --> Agents
    Entry --> Persist

    Persist --> Settings & AccessKey & DaemonState & Logs

    API --> HTTP & Socket
    Daemon --> API
    Agents --> API
```

## High-level layout
- **Entry point:** `src/index.ts` parses subcommands and routes execution.
- **API client:** `src/api` handles HTTP + Socket.IO, encryption, and RPC.
- **Daemon:** `src/daemon` runs in the background, spawns sessions, and maintains machine state.
- **Persistence/config:** `src/persistence.ts` + `src/configuration.ts` manage local state in `~/.piggercode` (`PIGGERCODE_HOME_DIR` names another folder); what belongs to one relay is in `servers/<relay>`.
- **Agents:** `src/backends/{claude,codex,agy}` hold what each agent needs for its terminal sessions and its background runs.

## Direct-session JSONL read progress (development)

The shared readers in `api/directSessions/filePaging` own byte paging for native
JSONL sources. If their existing read allowance cannot complete the next record
and no source has been consumed, they throw `JsonlRecordTooLargeError` with code
`JSONL_RECORD_TOO_LARGE`. Transcript paging, follow and full import fail explicitly
rather than repeating an unchanged cursor, skipping the record or claiming complete
history. A larger caller allowance can read the record intact. Incomplete JSON at
EOF remains pending for its writer to finish.

Display-title scans are advisory: their shared title-page adapter logs allowance
exhaustion through the default logger and retains the bounded fallback. An oversized
record therefore does not hide the session from discovery. These changes are in
development source; they do not establish preview or stable availability.

## Streamed transcript recovery (development)

`api/session/streamedTranscriptWriter` owns segment text, identity, and durable
settlement. Closing a segment freezes its completion or interruption intent and
separates it from subsequent output. A rejected terminal write retains the full
snapshot for the next flush with the same local id; unresolved delivery is recorded
in the default file log. While closed snapshots remain, the writer subscribes to
the session's existing connection-state events and retries them when its transport
comes online, including a reconnect that races an in-flight failed write. Retries
reuse the same local id and terminal state through the session commit queue, without
waiting for pending-input readiness or a new prompt. The subscription ends when
the snapshots settle or the writer is discarded. This retention is process-local;
it does not provide recovery after process exit or replacement of the session client.

`createKeyedStreamedTranscriptBridge` keeps writers with active, in-flight, or failed
segments and releases only drained writers. Codex tool boundaries wait for admission
into the existing session commit queue, while acknowledgement settles in the writer;
turn-end flushes await settlement and return the durable delivery summaries.

## CLI entry flow

```mermaid
flowchart TD
    Start([piggercode ...]) --> Parse[Parse subcommand]

    Parse --> Other{doctor, auth, daemon, session, ...}
    Parse --> Agent{claude, codex, agy or no subcommand}

    Other --> RunOther[Run that command]

    Agent --> Who{"--started-by daemon?"}
    Who --> |"No: typed by the user"| Ask[Ask the daemon for the session]
    Ask --> Window[The daemon opens a tmux window with the runner in it]
    Window --> Attach[This terminal joins the window]
    Who --> |"Yes: in that window"| Runner["Run the agent's own CLI as the session"]
```

`src/index.ts` is the CLI router; `cli/dispatch.ts` hands the subcommand over. `--help` anywhere behind a command prints a
page and runs nothing: `cli/helpPage.ts` names the commands with one page for all their subcommands, and the others answer
for each subcommand themselves. Every way to start or reopen a session ends in
the daemon, which opens the agent's own CLI in a tmux window (see "Terminal sessions"):

- `piggercode claude`, `codex` and `agy`, and `piggercode` alone (Claude), go through
  `cli/sessionStart/startTypedSession.ts`: it reads the options (`cli/agentCommandArgs.ts`), refuses what a
  terminal session does not take before anything is created, starts the daemon when it is not running, asks it for the session
  and joins the window. The session lives in that window: closing the terminal it was typed in, or leaving it with tmux's
  keys (`LEAVE_TERMINAL_KEYS`), leaves it running, and `piggercode attach` or the app comes back to it. Outside an
  interactive terminal the command refuses and names `piggercode session create`, which starts a session without joining it.
- `piggercode resume` joins a session that is running, and reopens one that has stopped before it joins it.
- The runner in the window is the same agent command with `--started-by daemon`, which only the daemon passes. It passes over
  an option it does not know (logged), since another version of the daemon may have added it.

An agent says through its catalog entry which of a start's choices its CLI would drop (`getTerminalLaunchOptionCheck`,
`docs/agents-catalog.md`). The typed start and `piggercode session create` share one start (`cli/sessionStart/startCliSession.ts`)
that asks it first: a choice reaches the agent or is refused by name, never dropped. The start stays on this computer unless
it names another one, and takes nothing over from a session whose shell the command runs in.

## Automated session targets and permissions (development)

Action machine discovery reads the authenticated account inventory on the selected
relay, independently of the caller's local daemon profiles. Revoked and replaced
rows are excluded; offline machines remain visible with `daemonRunning: false`.
An unreadable inventory reports an error instead of an empty fleet.

An explicit `machineId` in session creation dispatches and resolves its launch nonce
through exact-machine RPC. An unavailable target fails without local execution or
replacement-chain redirection. An older daemon's legacy spawn method is retried only
on the same selected machine after a method-capability refusal. Untargeted local
creation and trusted in-daemon transports retain their existing control paths.

The RPC acknowledgement boundary distinguishes typed pre-execution refusals from
uncertain submissions. A refusal clears uncertain launch recovery; transport errors
after dispatch preserve the launch nonce for recovery on the selected machine.

`--auto` is an alias for `--permission-mode auto` and uses the existing permission
intent parser. PiggerCode's session permission policy takes precedence over the native
agent's defaults; `--yolo` requests full access. Permission flags retain their
command-line ordering, with the last flag taking effect.

## Desktop-driven setup

The desktop app never asks the user to open a terminal to connect the computer it is running on.

In current development source, the desktop shell registers each release channel's custom URL
scheme (`piggercode`, `piggercode-preview`, or `piggercode-dev`) through Tauri's deep-link plugin.
The existing single-instance plugin forwards running-app links on Windows and Linux; macOS
receives Opened events. The main-window presentation owner handles revealing or recreating the
window. `installDesktopDeepLinks` subscribes before reading the plugin's startup URL snapshot
and delegates URL interpretation to the existing system-path and terminal-connect owners.
Terminal links reach `/terminal/connect` with pairing material in the fragment, where the
terminal URL reader accepts the bundled webview's `tauri://localhost` route carrier while
server addresses remain HTTP(S)-only. Router-provided fragments are resolved against the canonical
terminal route even when browser history still shows the previous page. Existing confirmation,
sign-in recovery, and URL clearing apply. This adds no automatic pairing approval. Channel-specific schemes allow installed channels
to coexist; the CLI's default
`piggercode://` link targets stable. Registration and cold/running/tray-only launches require live
OS validation; macOS registration must be checked in the installed application bundle.

It drives the same CLI subcommands the human flow uses, through the bundled `hsetup` sidecar
(`apps/bootstrap`), which the Tauri shell launches (`apps/ui/src-tauri/src/system_tasks/`). `hsetup`
is bundled inside the desktop app, not a separately released component.

```mermaid
sequenceDiagram
    participant App as Desktop app
    participant Hsetup as hsetup (bundled)
    participant CLI as piggercode CLI
    participant Relay

    App->>Hsetup: setup.thisComputer.v1 { relay, ring, account }
    Hsetup->>CLI: acquire/install managed CLI, piggercode --version
    Hsetup->>CLI: daemon service install --dry-run --json
    Hsetup-->>App: prompt setup.serviceConsent (only if the CLI reports a conflict)
    App-->>Hsetup: respond { approved }
    Hsetup->>CLI: server set --json (the app's relay)
    Hsetup->>CLI: auth status --json
    Hsetup->>CLI: auth request --json
    Hsetup-->>App: prompt setup.pairThisComputer (public material only)
    App->>Relay: approve the pairing (V2 sealed response)
    App-->>Hsetup: respond { approved }
    Hsetup->>CLI: auth wait [--replace-existing]
    Hsetup->>CLI: daemon service install / start / restart
```

### The interactive-kind seam

`hsetup` has two dispatch paths and a kind belongs to exactly one of them:

- **Interactive kinds** (`createDefaultInteractiveKinds()`, `apps/bootstrap/src/bin/hsetup.ts`) run
  under `createSystemTasksRunner` and can call `ctx.prompt()`, streaming a `prompt` event and
  suspending until the app answers over stdin. `setup.thisComputer.v1` is one.
- **Registry kinds** (`createHsetupSystemTaskRegistry()`, `systemTasks/registry.ts`) run to
  completion without reading stdin; a kind that prompts from there fails `prompt_required`.

`remote.ssh.bootstrapMachine.v1` is deliberately reachable from both maps — the same kind with the
same dependency defaults, exposed interactively for streamed prompts and through the registry for
callers that supply prompt resolutions up front. No other kind appears in both.

In current development source, CLI and desktop SSH bootstrap share the command builder and
JSON-result normalization in `packages/cli-common/src/systemTasks`. Only `auth.status` may
admit exit 1 with a version-1 `auth_status` envelope whose error is `not_authenticated`;
that result continues through server selection and pairing. Transport failures, malformed
auth envelopes, and other auth errors fail closed. Released daemon/service commands may
still return raw JSON objects rather than CLI envelopes.

Registry handlers can emit live callback progress through their execution context while awaiting
work; these callbacks use the same event validation, redaction, task identity, and timestamps as
yielded events. In current development source, desktop status inspection and explicit setup share
the acquisition producers and the `cli.acquisition.progress` payload owned by
`packages/protocol/src/systemTasks/acquisitionProgress.ts`. See
[Desktop-initiated CLI acquisition](binary-runtime.md#desktop-initiated-cli-acquisition) for its
progress, retry, and cancellation boundaries.

The prompt payloads are one wire contract, not a per-side transcription:
`packages/protocol/src/systemTasks/setupThisComputerTaskContract.ts` owns the shapes, the builders
the executor constructs with, and the parsers the app reads with. Prompt event data is redacted by
the runner (`SENSITIVE_PROMPT_DATA_KEY_PATTERNS`), so the pairing prompt carries public material
only: the terminal public key, the relay URL, the comparable key the CLI is actually configured
for, the account the run is pairing this computer to, the CLI's pairing requirement, and how
`hsetup` resolved that CLI. The runner redacts by *key name*, and `relayUrl` is not one of those
names, so the builder strips any `user:pass@` userinfo before the prompt becomes an event —
identity is unaffected because the comparable key ignores userinfo on both sides.

In current development source, explicit Connect, Repair and command-line changes share the
shell's `desktopSetupCoordinator` operation. It retains the exact task, target and prompt responder
in memory while Home, Settings and popovers subscribe or reopen; navigation releases presentation,
not the responder. The Home lifecycle adopts that same run and proves readiness through a fresh
runtime inspection and machine capability RPC after success. Nothing resumes across app restarts.

In current 0.2 development source, Update all retains its supplied plan, progress and Stop intent
beside the existing `machineUpdateRuns` action owner, scoped to the initiating server/account.
Closing Updates releases its detail subscriptions, not the batch; reopening adopts the same work.
The queued local CLI action captures its initiating task and completion scope before other items
run. Detail discovery remains lazy, and no batch resumes across app restarts.

### Managed-CLI install ownership: silent vs attended approval

Approving a pairing hands the requesting CLI the account content key, so the app decides **how** to
approve from install ownership. `apps/bootstrap/src/systemTasks/localFirstPartyCommand.ts` reports
provenance `managed` when this machine's managed install layout claims the binary: the
`current.version` marker that `installVersionedPayload` writes under `~/.piggercode`, plus the payload
it names under `versions/<versionId>`. Everything else is `override` — an explicit env override
(`PIGGERCODE_BOOTSTRAP_CLI_PATH`, `PIGGERCODE_BOOTSTRAP_PIGGERCODE_PATH`), a repo-local checkout, or a binary
that merely exists at `<installRoot>/current` with no install behind it.

**`managed` is an ownership record, not verified publisher provenance.** The marker is a plain text
file in the user's own home; any process running as the user can write it and the binary beside it.
Release verification (minisign-checked checksums in
`prepareFirstPartyComponentPayloadFromGitHubRelease`) happens at download time and is not re-proved
on resolve. So the fact `managed` establishes is "this app's install path put it there", not "this
binary is official PiggerCode".

That fact is still the right one to act on, because it selects the approval mode rather than
asserting authenticity:

- **`managed`** — `approveSetupPairingForTarget.ts` approves silently, so ordinary first-run
  onboarding is zero-interaction.
- **`override`** — the app asks the person at the keyboard once, naming the resolved binary
  (`apps/ui/sources/setup/presentUnmanagedCliConsent.ts`). Accepting approves; declining refuses
  with `cli_not_approved` and setup is deferred rather than retried. A surface with nobody to ask
  refuses with `cli_not_managed`.

The invariant this preserves is deliberately narrow: **the app must not release the account content
key UNATTENDED to a CLI its own install path did not place.** The identical key is already released,
attended, to any CLI the user pairs by QR code (`useConnectTerminal`), so a hard refusal for
developers and forks running a CLI they built themselves would buy no security — only a dead end.

Approval is also bound to the account: the executor states the `expectedAccountId` it was started
with on the prompt, and the app refuses (`account_mismatch`) when that is absent or is not the
account the app started this run for — the sealed response carries that account's content key. The
credentials read for the target must also name that original account in their token: a later
sign-in on the same profile cannot approve a retained run with another account's key. A mismatch
is refused before sealing or any relay request; an unreadable token is `credentials_unusable`. The
prompt's account, relay, CLI identity and pairing-requirement checks are **hard** refusals and are all
settled before install ownership is considered, so none of them can be talked past by a dialog.

Later same-user filesystem tampering with an already-installed managed CLI is **explicitly outside
the threat model**: there is no runtime attestation, per-launch hashing, or signed receipt, because
a process running as the user could defeat any of them. `happierCli.ts` additionally enforces one version floor
(`SETUP_CLI_VERSION_FLOOR`) so setup drives a CLI whose command contract it knows; below the floor
an installed managed CLI uses the recoverable update transaction in current development source,
and an override CLI fails immediately. The prepared target must satisfy the floor before activation.

### One default channel per PiggerCode home

A PiggerCode home has one default `piggercode` command and one default-following background service, and
both belong to the **default release channel** (`default-cli-release-channel.json`; the service runs
that channel's `~/.piggercode/bin/piggercode` shim). Two rules keep a second channel from fighting it:

- **Installing another channel never takes the default.** `installVersionedPayload` keeps the
  recorded default channel (marker and `piggercode` shim) whenever that channel's managed CLI is
  installed; the installed channel only gets its own shim (`hprev`, `hdev`). It becomes the default
  on a first install into an empty home, or when the user chose it explicitly — the official
  installers' `self __install-payload --channel` passes `selectAsDefaultReleaseChannel`. So a desktop
  app, a `self update` or any other acquisition of a second channel never changes which CLI the
  user's terminal and the service run.
- **An app of another channel adopts the default channel's CLI.** hsetup resolves the CLI through
  `resolveLocalHappierCliReleaseRing` (`apps/bootstrap/src/systemTasks/happierCli.ts`): while the
  default channel's managed CLI is installed, a preview app on a stable home drives status, relay,
  pairing and service commands through the stable CLI. Every ownership and version check therefore
  compares the running daemon with the CLI its service actually runs, and the install dry-run never
  proposes replacing the default channel's service. With no managed CLI of the default channel, the
  app's own channel is acquired (and, being the first install, becomes the default). An env override
  (`PIGGERCODE_BOOTSTRAP_CLI_PATH`) still wins over both.

`daemon.service.status.v1` reports the answering CLI's update state as `cli.update`
(`{ currentVersion, latestVersion, updateAvailable, managed }` plus the K5 facts below, from
`piggercode daemon status --json` → `cliUpdate` — never a network read on that path; a stale cache is
refreshed by the existing detached `self check`). A `start` issued while the service's own daemon
still runs another CLI version is promoted to `restart` on every platform (`systemctl start` on an
active unit is a no-op).

### One daemon per relay on one machine

A PiggerCode home can run one daemon per relay profile at the same time (`piggercode daemon status --all`
lists them), so this computer can serve sessions from several relays at once. A daemon's lifecycle
scope is its lifecycle directory — `servers/<PIGGERCODE_DAEMON_LIFECYCLE_SCOPE_ID or active server id>/`,
holding its `daemon.state.json` and `daemon.state.json.lock` — and only that scope is its to manage:

- **Start-up orphan reap** (`reapCurrentLifecycleDaemonOrphansBeforeStart`, `src/daemon/multiDaemon.ts`)
  stops only live daemons that published state in the starting daemon's own lifecycle directory and
  are not its preserved owner. In practice that is a pre-canonical CLI whose ring-scoped
  `daemon.<ring>.state.json` and lock sit beside the canonical ones, which the canonical lock cannot
  exclude. A daemon without a control token is reported, never stopped. Other relays' daemons live in
  other lifecycle directories and are never touched.
- **Service install conflicts** (`src/daemon/service/daemonInstallConflict.ts`): a pinned target
  competes with a service of the same instance id, and on its own ring with a service serving the
  same relay (same profile id or same `createServerUrlComparableKey`) or whose relay is unknown. The
  default-following service serves the persisted active profile, so a pinned service for another
  relay coexists with it; one for that same relay still competes. Pinned services for different
  relays coexist.
- **Services under Happier's names.** Before the rename this fork installed `happier-daemon.<segment>`
  units and `com.happier.cli.daemon.<segment>` LaunchAgents with `HAPPIER_*` keys
  (`PREVIOUS_NAME_DAEMON_SERVICE` in `plan.ts`; Linux and macOS only). Only install discovers them
  (`includePreviousNames`). One whose home is this home, directly or through a link such as
  `~/.happier` → `~/.piggercode`, and whose identity is the target's is the target under its old
  name: install removes it whatever the strategy, and a daemon that recorded its label is not an
  owner conflict. Other ones in this home compete like any service; ones in another home are
  another installation and are left alone.
- **A service per relay is pinned.** `daemon service install` without `--instance`/`--ring` installs
  the single default-following service (an explicit `--server` only scopes that invocation); a relay
  gets its own service with `--server <id> … --instance <id>`, or through desktop setup's `pinned`
  placement (`PIGGERCODE_DAEMON_SERVICE_TARGET_MODE=pinned`). For a terminal install, use
  `piggercode --server <profile-id> service install --instance <service-id> --autostart on-demand --json`.
  `--server` is a root prefix flag and selects the relay; `--instance` names the service and does
  not select a profile. The service id may differ from the profile id. Address later service
  status/start/stop/restart commands with the same prefix and instance. If the caller inherits a
  `PIGGERCODE_DAEMON_LIFECYCLE_SCOPE_ID` for another relay, clear it first: the root profile selector
  updates endpoint/profile selectors but not the inherited lifecycle scope. `daemon status --all`
  (`listDaemonStatusesForAllKnownServers`) reports for each relay the service that serves it: its
  pinned service, else — for the persisted selection only — the default-following one.
- **Background-service repair** (`buildBackgroundServiceRepairPlan`, used by `service repair`,
  `doctor repair`, the guided repair `self update` offers and the 0.2.3 migration) removes a pinned
  service only when it serves the current relay (the legacy per-server unit, or a duplicate under
  another profile id), through the same `daemonServiceRelaysMayMatch` rule. A pinned service for
  another relay is never repaired away. Every service a repair removes is listed before consent and
  before `--yes` applies (`renderPlannedServiceRemovals`). Before removing a definition, the repair
  executor captures its autostart mode, desktop-management marker and bundle attribution through
  the installer's `readDaemonServicePreservedInstallOptions`. The plan identifies the replaced
  default (or the migrated current-relay pin when no default exists); its captured settings flow
  into reinstall. Rollback restores each removed service with its own settings. In-place rewrites
  use the same installer-owned preservation logic.
- **Selecting or signing in to a relay that has its own pinned service** (`server use` / `server set`
  through `runServerSelectionBackgroundServiceFollowUp`, `auth login` and setup through
  `reconcileDefaultFollowingBackgroundServicesAfterAuthentication`): that relay is already served, so
  the default-following service is not restarted (it would only leave the previous relay) and says
  so; it goes idle for that relay at its next restart. A pinned service that waited for the sign-in
  goes on by itself. `--json` reports the same outcome as `data.backgroundService`
  (`resolveServerSelectionBackgroundServiceOutcome`).
- **An installed definition means the service manager accepted it.** Setup and every other command
  read from it whether this computer has a background service. When the manager refuses a first
  installation (`installDaemonService`), this definition is removed again and nothing else, so the
  next `setup` or `service install` runs in full; a service that was there before stays.
- **A refused service action fails its caller.** `service install|start|restart` that finds another
  daemon in charge, and `service start|stop|restart` without an installed service, say why and exit
  with 1. With `--json` they exit with 0 and the answer carries `ok: false`. `service stop` is not
  refused for another daemon: it stops its own service and names the one that goes on running.
- `daemon stop` stops the current scope only; `daemon stop --all` and `auth logout --all` deliberately
  stop every relay's daemon.

### Confirmed daemon stop outcomes (development)

Current 0.2 development source reports `not_running` separately from a confirmed `stopped`
result. `controlClient.stopDaemon` owns single-daemon stop confirmation: startup-only lock
holders remain alive and return `daemon_stop_incomplete`; stale live owners whose process
identity cannot be read also remain incomplete, while startup/health diagnostics retain their
stale-ignore policy. Graceful stop waits for process exit, and forced stop requires daemon process classification and confirmed death after the
existing TERM/KILL waits. The shared process signal probe treats access denial and unknown
probe failures as inconclusive, preserving live ownership. For a PID hidden by a namespace,
the existing authenticated control probe establishes publication presence. Its transport failures
remain unverified. After observing a hidden owner through authenticated ping or an accepted
authenticated stop, confirmed stop requires the matching lifecycle lock to release after control ceases, because control closes before final cleanup; without an
observed lock confirmation remains incomplete. Ordinary dead publications remain absent, and stop
reclaims their unchanged state and matching lifecycle lock through persistence's exact-owner file
primitive. Cleanup requires proven process absence and the captured lock bytes; a replacement
state or lock cancels reclamation. Live, inaccessible, unverified, and hidden owners are not
reclaimed by the stop observer. Status
projections and service-update readers share the same presence owner; full daemon health inspection
also validates process identity. An unverified publication remains explicit in status output and
blocks service-update planning until authenticated presence can be observed. Initial startup-only
locks outside an observable PID namespace,
with no authenticated publication, cannot establish that namespace relationship.

`multiDaemon.stopAllDaemonsBestEffort` attempts every durable publication under the home's
servers directory, including removed profiles, all release-ring filenames, and startup-only
locks. It attempts siblings after a failed target and returns a confirmed stopped count or
`not_running`. It re-enumerates the same inventory after shutdown to detect a live successor
publication or startup-only lock before `auth logout --all` can delete the home.
After an observed hidden owner stops, namespace uncertainty remains scoped to its exact
publication and lock path; unrelated stale release-ring siblings retain ordinary absence and may
be reclaimed with the same proven-dead ownership checks. Normal shutdown cleanup remains owned
by the daemon lifecycle holder; persistence owns narrowly scoped departed-publication reclamation.
Stop commands and authentication report the returned outcome, and logout-all preserves the
home on incomplete stop. Restart remains best effort for its stop phase, logs incomplete stop
through the default file logger, and requires its existing distinct running identity proof.

### One CLI update transaction (plan R13 f)

`runManagedCliUpdate` (`packages/cli-common/src/firstPartyRuntime/runManagedCliUpdate.ts`) is the
only way a managed first-party CLI is updated in place. `piggercode self update`, the desktop's
bootstrap `cli.update.v1` and the daemon-hosted remote `cli.update.v1` all run it, always from the
version being replaced. Current development source also uses it for desktop setup's replacement
of an installed managed CLI below the setup floor; the bootstrap adapter rejects a below-floor
target before activation and shares the explicit update's service observation/restart planner:

1. **Admission.** The transaction first takes both locks described in step 4 — before it downloads
   anything — so a concurrent update is refused at once and never downloads, and a caller learns
   the attempt was admitted (`onAdmitted`) before it waits for the download. One update per PiggerCode
   home runs at a time; its download is the only one.
2. **One target version.** The ring's newest release (or `--to <exact version>`, tag
   `cli-v<version>`) is resolved once by the acquisition owner
   (`prepareFirstPartyComponentPayloadFromGitHubRelease`, every OS including Windows) and downloaded
   with its minisign-verified checksums; every later step is bound to that version.
3. **Smoke.** The staged executable's `--version` must equal the target, or nothing is activated
   (`cli_update_smoke_failed`).
4. **Capture, then activate without pruning,** under two locks
   (`withFirstPartyPayloadMutationLock.ts`): the install root's (`<installRoot>.mutation.lock`) and
   the home-wide activation lock (`<home>/first-party-activation.lock`), because launchers
   (`<home>/bin`) and the default-channel record are shared by every channel.
   `installVersionedPayload` takes both for any component with launchers or the default-channel
   record. A busy lock fails at once (`FIRST_PARTY_PAYLOAD_MUTATION_IN_PROGRESS`); a lock whose
   holder process died is reclaimed under `<lock>.reclaim`, so two reclaimers can never both remove
   it, and a holder only ever removes its own lock (token). A lock release that fails after the
   outcome is settled never changes it: it is reported as a diagnostic (`onWarning`, stderr by
   default), and the lock left behind names a pid that the next holder reclaims once it has exited.
   The capture
   (`restoreInstalledPayloadState.ts`) records the `current`/`previous` markers (which name the
   pointer targets) and the default-channel record, and moves every launcher the activation will
   rewrite into this transaction's own `<home>/bin/.update-rollback/<id>/` (renaming works on a
   running Windows `.exe` where deleting it does not). If moving one fails, the ones already moved
   are put back first. Nothing removes another transaction's set-aside entries.
5. **Restart and prove** every service daemon that ran before the update — this home's and ring's
   default-following service and each pinned service (one daemon per relay) — through the CLI
   service owner (`daemon service restart` run by the activated binary, addressed to that service —
   its ownership wait is the budget); then each must report the target version. Every daemon is
   attempted before a failure is reported by service label. Only the services the update owns —
   the default-following one and pinned services the desktop manages (`managedBy: desktop`) —
   decide success: their failure rolls back. A user-owned pinned service is restarted too, but a
   failure there is named (stderr for the CLI, a `cli.update.restartServices` progress event for
   the desktop) and the update is kept. `last-update.json` says `pendingReconnect` meanwhile.
6. **Commit** (drop this transaction's set-aside launchers, prune to current + previous + every
   version a running session or a statusline setting still points to; `resolveActiveCliPayloadVersionIds`
   decides, and the desktop asks the new CLI for it with `self __versions-in-use`; without an answer
   nothing is pruned) **or recover:** restore everything captured, restart the previous binary and prove it, and only then
   report. Rollback happens only when activation or that local proof failed — never because the
   relay is unreachable: a machine that is offline after a good local restart has updated.
   `rolledBack` means the previous daemon is back and proven (or none was running); a restore that
   failed, or a restored version whose service did not come back, is `failed` and says which.
7. **Record every end** in `<installRoot>/last-update.json` (`CliUpdateLastResultSchema`) through
   its one writer — failures before activation included (release, download, verification, unpack,
   smoke; `targetVersion` is `null` only when no release could be resolved). A refusal because
   another update holds the lock records nothing: the record belongs to the attempt in progress. A
   record that cannot be written never blocks recovery; it is reported on stderr (the updater's log
   for a remote update).

**What recovery covers — and what it does not.** Recovery covers activation and restart failures
this process catches. It does **not** cover the updater itself being killed or the machine losing
power mid-transaction (a set-aside directory may then be the only copy of a launcher, which is why
nothing deletes other transactions' entries), it proves the previous binary's compatibility with
state a failing new daemon wrote only for the supported predecessor transition below, and it does
not supervise the service manager beyond the one restart it performs (systemd/launchd/Task
Scheduler restart policy is theirs).

Which daemons come back is one rule, `planServiceDaemonsRestartAfterCliUpdate`
(`packages/cli-common/src/firstPartyRuntime/serviceDaemonsToRestartAfterCliUpdate.ts`): the
default-following service and every pinned service of this home and ring whose own service ran its
daemon before the update — never a manual daemon or another ring's service. Only the observation
differs per caller: the CLI (`planServiceDaemonsRestartAfterUpdate`, used by `self update` and, on
Windows, `self __install-payload`) reads the installed definitions and each service's lifecycle
directory in-process; bootstrap reads `daemon status --json` through `createSelectedCliInvocation`
(inherited relay selectors cleared) plus each pinned service's status from `daemon service list
--json`.

**Windows.** The two local paths differ. `piggercode self update` stops the payload's processes before
activation (`quiesceInstalledCliWindowsPayloadOwners`: `service stop`, `daemon stop --all
--kill-sessions`, `taskkill /T` — **running sessions are ended**, on every relay), as the installer
does; each service daemon observed before that stop is restarted afterwards (above), a manual
daemon is not. The
desktop's `cli.update.v1` does not pass that step: it relies on the launcher move-aside and does
not end sessions, but it is unverified on a real Windows host. Remote update is disabled on Windows
(below).

**Rolling back across a migration.** The previous version must read whatever the new one wrote
before it failed. CLI self-update callers are ≥ 0.2.13; current desktop hsetup can also replace
an installed 0.2.12 CLI to satisfy its 0.2.13 setup floor. The persisted
formats a new daemon may migrate at start are forward-tolerant within 0.2 (settings
`SUPPORTED_SCHEMA_VERSION` 6 is unchanged since 0.2.12 and a newer schema only logs a warning). No
0.2 release forbids rollback; the first release whose migration an older reader cannot read must add
a rollback floor to this transaction before it ships.

**K5 — per-machine update facts.** `readCliUpdateFacts` (`apps/cli/src/cli/runtime/update/cliUpdateFacts.ts`,
schema `CliUpdateFactsSchema` in `@piggercode/protocol`) reports `currentVersion`, the ring-filtered
cached `latestVersion`, `channel`, `installSource` (`managed` only when the running entry is
inside its ring's recorded install — the executable itself, or the `package-dist` script when the
background service starts it through the bundled JS runtime; npm/brew name their own update
command), `updateCommand`, `canUpdateRemotely` and `lastUpdate`. Every daemon publishes it in its
encrypted machine metadata as `cliUpdate` on its first connect after start, whenever
`last-update.json` changes (the daemon watches its install root — no poller;
`watchLastCliUpdateResult`) and whenever the version-check cache is rewritten
(`watchCliUpdateCheckCache`, a watch on the cache folder), and `daemon status --json` extends
`cliUpdate` with it. The update-check cache has one writer (`self check`, `recordCliUpdateCheck`)
and one ring-filtered reader (`readCachedCliUpdateState`, `packages/cli-common/src/update`) used by
the notice, the status, doctor repair and K5; doctor never writes it or calls npm itself.

**Freshness.** The app's update-facts request reaches `tool.systemTasks` on every online machine.
Each read runs the machine's daily version check when it is due, and the app's "check for updates"
(the request's `bypassCache`) runs it at once (`maybeRefreshCliUpdateCacheInBackground`: a detached
`self check --quiet` under the check's single-flight lock, which the check gives back when it ends —
or at once when it could not start — so a check right after a failed one is not held back). The check rewrites the cache and the
daemon republishes, so the app compares against the latest version the machine last looked up.
"Check for updates" is one action in the app (`useCheckForUpdatesNow`, offered in Settings › About
and on the Updates surface): this app's own check plus that request to every online machine. On the
desktop, this computer's row comes from the local inspection, which is read again whenever its
daemon's published versions disagree with it (`UpdateFactsBackgroundRuntime`). Since app 0.3.43 the
app's own check (the desktop or Android package, Expo OTA where enabled, and on the web the served
deployment, `/.well-known/happier-ui-deployment`, which before was asked only at first use, on reconnect
and when the tab became visible) is counted while it runs (`updates/updateCheckInFlight.ts`), a failed
check asked again from its row included (`useAppUpdateStatus.run` retries it as the explicit check):
the Settings row shows `Item`'s loading spinner and "Checking…", the Updates screen's text button its
spinner, and afterwards the row says when the app last checked (`AppUpdateStatus.checkedAt`, the
package's or the web build's; an answer without a valid deployment id is not a check). The machines'
answers arrive on their own rows. A check that never settles keeps the spinner (no deadline exists for
these checks).

**The desktop app keeps this computer's CLI current.** When the app opens and on "check for
updates", it has the installed managed CLI look for a newer release itself (`cli.check.v1`: hsetup
runs that CLI's `self check`, which downloads nothing), so it learns of a release whatever version
the CLI runs, then reads this computer again. When the row offers an update, the app runs it
(`cli.update.v1`, the row's own action) without being asked — once per version in an app session;
a failed update stays on the row with its retry. The update restarts every running service of this
home, so the app does this only when it is the app's alone and in order
(`canKeepThisComputerCliCurrent`): a CLI the app installed, every service here listed and managed by
the app (none the person set up), and the service for the app's relay `connected` for the account
the app is on. Otherwise the row's Update button is left to the person. Such a computer runs no
agents, so the restart only reconnects its shared folders. `cli.check.v1` checks the releases of the
CLI the computer actually runs (its adopted ring), never the app's ring by default.

**Remote.** The daemon's `tool.systemTasks` capability lists `cli.update.v1` only when
`canUpdateRemotely` and, for a daemon a background service started (its service label is in its
environment), the update's own restart plan includes that service
(`wouldUpdateRestartServiceDaemon`), so an update never reports success while the daemon keeps its
old version (presence = capability; older daemons never list it). The kind starts
`self update` detached from the daemon's own binary (output to `logs/cli-update-<ms>.log`) and
answers `{ started: true, currentVersion, channel, logPath }` only once the updater reported on
its admission pipe (`updaterAdmission.ts`: fd 3, one JSON line, then closed — stdout/stderr stay on
the log) that it holds the locks; an updater refused admission (`cli_update_in_progress`, whose
outcome another attempt owns) or ending before it reports (`cli_update_start_failed`, naming the log)
fails the task instead, so a refused attempt is never shown as started. The updater outlives the
service restart because systemd uses `KillMode=process` and launchd `AbandonProcessGroup`. The
outcome is observed when the machine reconnects: its metadata carries the new (or restored)
version and `lastUpdate`; an attempt that ended without a restart (e.g. the download failed) is
republished by the still-running daemon when the updater records it. npm/Homebrew installs are refused with their exact update command
(`cli_not_managed`). Windows reports `canUpdateRemotely: false`: its update stops the payload's
processes with `taskkill /T`, which would end the updater (a descendant of the daemon), and Task
Scheduler's treatment of a detached descendant across `/End` is unverified.

Current development UI preserves an explicit failed outcome even when its target version is the
version answering now; version equality can settle a pending reconnect, but does not prove service
recovery. The Updates row's session-restart note follows the item's machine identity, including
this computer.

### App → CLI, with no ambient fallback

The relay direction is one-way at setup: the **app** tells the CLI which relay to use. The
executor requires an explicit `activeRelayUrl`, `activeWebappUrl`, `expectedAccountId` and
release ring, and fails `invalid_params` before running anything when one is missing. The app's
own server profile id is deliberately *not* part of the spec: the CLI keeps its own profile store,
and the pairing prompt carries the comparable key of the relay the CLI actually configured rather
than an echo of an app-side id. It never reads the CLI's currently configured relay as a fallback — that fallback is
what let setup silently configure the wrong relay. The two stores stay separate on purpose: the
app persists its own server profiles and the CLI persists its own; pairing is the bridge, and
`server set` is the only direction that crosses.

Every command a setup run issues goes through one relay context built once from the target
(`createSetupCliScope`, `apps/bootstrap/src/systemTasks/localDaemonCli.ts`, plan R13 a). Both of its
invocations clear every server selector the app process inherited (`PIGGERCODE_SERVER_URL`,
`PIGGERCODE_WEBAPP_URL`, `PIGGERCODE_LOCAL_SERVER_URL`, `PIGGERCODE_PUBLIC_SERVER_URL`,
`PIGGERCODE_ACTIVE_SERVER_ID`, `PIGGERCODE_DAEMON_LIFECYCLE_SCOPE_ID` — a stack/dev launch exports them,
and the CLI prefers an env-selected profile over a URL it does not match), so a launch pinned to one
relay can never preview another and then write to its own. `target` adds the selected relay through
the CLI's env server selection for the reads made before the run may select it; `selected` answers
for this home's persisted selection — before `server set` the relay the default-following service
serves (the lifecycle observation), from `server set` on the target (pairing, service
install/start). One context rule covers reads and writes: every other command bootstrap issues
about this computer — the app's status read `daemon.service.status.v1`, service
start/stop/autostart, `cli.update.v1`'s restart and verification — runs with the same cleared
selectors (`createSelectedCliInvocation`, the default for any invocation without an explicit
environment), so the app proves ready exactly the relay setup wrote even under a stack pin. PATH
exposure keeps the process environment (it is not relay-scoped).

The install dry-run that decides consent runs **before** `server set` (no mutation before consent),
so hsetup scopes it to the relay the app selected through the CLI's env server selection
(`PIGGERCODE_SERVER_URL`/`PIGGERCODE_WEBAPP_URL`/`PIGGERCODE_LOCAL_SERVER_URL`, nothing persisted): ownership,
takeover and conflicts are per-relay facts, and judging them against the CLI's previous relay would
block on a pinned service that does not conflict or offer to take over a manual daemon the apply can
never reach. The same dry-run reports an installed service whose definition would switch between a
user-installed CLI (npm, Homebrew) and the managed CLI — in either direction — as an
`installConflict` with `runtimeReplacement: { current, replacement }`, so the existing service-consent prompt names both
before anything is rewritten; the consented apply rewrites it even where the definition comparator
treats launchers as equivalent (macOS). `service start` / `restart` refresh a drifted definition
(new template arguments, a moved node path). The refreshed definition launches what the installed
one launches (`resolveDaemonServiceRefreshRuntimeTarget`): the managed shim stays the shim, and the
managed Node with a script stays that Node, with the script of the version recorded as current. The
lists that call a definition outdated ask the same function, so the version that runs the look does
not matter; the look at the end of `self update` is still made by the replaced one. (Until 0.3.87 a
refresh wrote the asking CLI's own Node and script: an update turned the shim that `service install`
writes into the other form, and the next look reported it.) A refresh never switches between two
CLIs either: the same
`describeDaemonServiceRuntimeReplacement` predicate — the launcher crossing the managed install
layout boundary (`isManagedCliDaemonServiceLauncher`: a managed shim or a payload under a channel's
install root) either way — leaves the definition as it is and starts what is installed, so the
desktop's quiet start of a stopped service (D6) runs the CLI the service already runs and any switch
goes through the install dry-run's consent and the strict install.

**One CLI per computer (plan R12).** That consent is asked at most once per decision: when the
executor has asked "Let PiggerCode manage it / Keep my own" (prompt `setup.cliChoice`, before any write;
see [One CLI per computer](binary-runtime.md#one-cli-per-computer-plan-r12)), a recorded **manage**
answer — **manage** or **own** — is the consent for a dry-run whose only change is
`runtimeReplacement` (no competing services, nothing to remove, no takeover), and the apply runs
`--replace-existing` without a second prompt; its failure fails setup rather than being logged and
skipped (plan R13 b). Account and relay consent stay separate. After **Keep my own**,
`resolveManagedDaemonServiceShimPath` returns no managed shim for this PiggerCode home, so the kept
CLI's `service install` targets that CLI itself, and a service that ran the managed shim is reported
as the `runtimeReplacement` toward it and switched by that install — never by a start/restart
refresh. Settings ›
This computer › Command line names the answer ("Managed by PiggerCode" / "Your own — path"), shows the
old copy's removal command after **manage**, and its change action reruns the same setup run with
`reconsiderCli: true`.

In current development source, when the active relay is served by a user-owned pin, that action
adds `cliOnly: true` to the same bundled executor. It asks and records the home-wide CLI choice,
resolves the selected CLI and uses the existing PATH owner, then skips relay, authentication and
service convergence. The result reports `machineId: null` and `serviceAction: none`; it supplies
no readiness proof. `cliOnly` requires `reconsiderCli: true`. Managed acquisition and any required
below-floor upgrade retain their existing owners and update/restart contract.

`auth status` and the daemon status block of `piggercode daemon status` name the relay by host and the
signed-in account by its readable label (profile username, else display name) and a short id, and
their JSON carries `accountLabel`/`relayHost` (`auth status`) and `auth.accountLabel` (`daemon
status`), so a person can compare this computer's identity with the app's.

Readiness is never claimed from the executor's success. It is re-read afterwards from
`piggercode daemon status --json`, whose `runtimeConvergence` block describes the *running* daemon —
authenticated control reachable, the installed service owning that process, machine id and CLI
version matching. Host-visible PID equality is never required, so a daemon in a container whose
PID is hidden still reports ready when its authenticated control answers.

The same response's `service` block carries `targetMode` — `default-following` or `pinned`, read
from the installed service definition's own declaration (its file name is only the fallback for
definitions installed before that declaration existed). It is `null` when no readable definition
proved a mode, and absent from CLIs that predate the field; neither may be read as
`default-following`. "A service is installed" and "a service this app may repoint on its own" are
different facts, and only `targetMode` separates them.

In current development source, status attributes an installed service to this PiggerCode home only
when its definition declares the same home. A default label, systemd unit or scheduled-task name
is global to the OS user and ring; finding that name alone does not establish ownership. Foreign
or unknown homes report no installed service or autostart mode here, and targeted lifecycle
commands fail with `foreign_home_service` before changing their definitions or OS jobs.
The desktop's aggregate controls skip an uninstalled service even when a manual daemon is running.

The same block carries `autostart` — `at-login` or `on-demand`, the CLI's own
`DaemonServiceAutostartMode` vocabulary. One reader recovers it
(`readInstalledDaemonServiceAutostartMode`), and on macOS it reads the **platform's own trigger**:
the LaunchAgent's `RunAtLoad`, which is what launchd will actually do, so a hand-edited plist
reports honestly instead of echoing a stale declaration. Linux and Windows keep the declaration the
installer recorded in the definition (`PIGGERCODE_DAEMON_SERVICE_AUTOSTART`), because their real
trigger is a `systemd` enable symlink / a scheduled-task trigger and reading either needs a
subprocess this synchronous reader runs on the healthy status fast path. It is `null` when nothing
proved a mode, and absent from CLIs that predate the field; as with `targetMode`, neither may be
read as a mode. The whole seam — the status field, the hsetup task param, the desktop hook and the
`--autostart` flag — uses those two words, so nothing between the switch and the service definition
translates a boolean.

Applying a mode is `install`, the CLI's idempotent convergence command. On Linux, when the mode is
the only difference from the installed unit, the plan applies the login trigger
(`systemctl --user enable|disable`) and **skips the restart**: a preference switch must not drop the
daemon the user is working through. macOS and Windows have no equivalent — their trigger lives in
the definition (`RunAtLoad`) or in the registered task, so applying it re-bootstraps
(`launchctl bootout` → `bootstrap` → `kickstart -k`) or re-creates and re-runs the task, which
restarts the daemon. In current development source, Windows user tasks are registered through
the shared service planner with the invoking user's SID, `InteractiveToken` and `LeastPrivilege`.
At-login uses a `LogonTrigger` scoped to that SID, so registration does not request an all-users
logon trigger or a password. On-demand registers no trigger and omits
`-StartWhenAvailable`, so Task Scheduler can neither schedule a start nor catch it up as a missed
start; `schtasks /Run` — the CLI's `service start` — remains the only thing that starts it. On macOS
an `on-demand` LaunchAgent also carries **no** `KeepAlive`:
launchd.plist(5) documents `SuccessfulExit` as implying `RunAtLoad`, so keeping it would re-arm the
login start the mode exists to remove — at the deliberate cost of no crash relaunch while
on-demand.

### Desktop control of the background service

Desktop settings carries **one** login-start switch (R16 b). **Stay connected in the background** is the
*installed service* (`useDesktopBackgroundServiceAutostart.ts`), and it changes what this computer does
when nobody is signed in at it. Its subtitle says so plainly, because turning it off trades away the
capability PiggerCode exists for: with it off, phone and browser cannot reach this computer once the app
quits. The desktop app's own login item is no longer a separate setting: it **follows** this one
(`src-tauri/src/autostart.rs`, the only writer) — on `at-login` the app starts at login in menu-bar mode
(`--menu-bar`: tray and, when enabled for the signed-in account, the desktop pet overlay; no main window), on `on-demand` it has no login item, and while the mode
is unknown the login item is left as it is. A login item written by an earlier version (no arguments)
is rewritten with `--menu-bar` the first time the setting is seen on. Debug builds never write it.

An app update still opens the main window after a login start. The native updater writes
`updater-relaunch.json` beside `tray-state.json` before calling the platform installer, because
the Windows updater exits inside that call. The file records `{ "fromVersion": "<app version>" }`;
startup consumes and deletes it before window registration, overriding `--menu-bar` only when
the running version differs. Failed installs clear the file and retain the downloaded package
for Retry; malformed or same-version intent never turns a normal login start into a window.

Both directions go through the CLI that owns the service definition, sequenced by two hsetup kinds
that extend the existing `daemon.service.*` family (`apps/bootstrap/src/systemTasks/kinds/daemonService.ts`):

| Kind | CLI command | Proof |
| --- | --- | --- |
| `daemon.service.autostart.set.v1` | `piggercode daemon service install --autostart=<at-login\|on-demand> --json` | Re-reads `service.autostart`; a CLI that cannot report it fails as `daemon_service_autostart_unsupported`. |
| `daemon.service.stop.v1` | `piggercode daemon service stop --json` | Re-reads status; a still-running daemon fails as `daemon_service_still_running`. |
| `daemon.service.start.v1` / `daemon.service.stop.v1` with `relayUrl` | the same command, scoped to the one service serving that relay | The tray's per-relay rows (R16 c): only that service is touched; a pinned service the user set up fails as `service_user_owned`, a relay nothing here serves as `daemon_service_not_found`. |

Neither kind restates a platform rule — the CLI owns every one of them (INV9) — and neither trusts
a command's own success.

With the service installed `on-demand`, the app stops it as it quits. The main window never closes (it hides
to the tray), so "the app closed" is the app *exiting*, which happens once and never per window.
`src-tauri/src/shutdown.rs` holds that exit exactly once and hands the decision to the webview,
which is the only place that knows what is running here.
`apps/ui/sources/setup/resolveDesktopCloseDaemonDecision.ts` decides: a service that starts at login
keeps running **and so does the tray** — the webview answers `desktop_finish_shutdown({ outcome:
'menuBar' })` and the app releases the main window and its Dock icon while keeping the tray process and
any enabled desktop pet overlay (`src-tauri/src/menu_bar.rs`); an unknown mode quits outright and
touches nothing; otherwise active agent sessions **on this computer** turn the stop into a question,
and without them every desktop-managed service stops silently. The app sees only the sessions of the
daemon serving its own relay, so the stop is put as a question without claiming sessions whenever
that is not every service it would end: the status producer's `runningManagedServiceCount` is
unknown or counts a running managed service beyond that one (a relay's own "Connect … too" service).
The setting quit follows — like Settings' toggle and the tray's check item — is the producer's
`managedServiceAutostart` (the common mode of every managed service; unknown when they disagree),
never the default-following service's own. The tray's second Quit, **Stop
background services and quit**, carries `{ stopServices: true }` with the same one handoff and stops
them whatever the setting says (still asking when sessions run or cannot be seen). "Keep running" on
that question keeps the tray when the services start at login. A stop that fails is never swallowed:
the webview shows the window, says so with bootstrap's reason, and answers `menuBar`, so the process
stays in the tray with the services visible and the quit can be retried. A quit before this app open
has read the setting uses the native side's last known login-start setting, which the handoff
carries as `startAtLogin` (kept in `tray-state.json` across launches; `null` only when no setting was
ever observed): on keeps the tray and touches nothing; off owes the stop, which — nothing read yet,
so no session visible — is asked about before anything stops. The asymmetry is deliberate — leaving the
daemon running costs nothing the user did not already have, while stopping it can end in-flight
agent work — so the service is only ever stopped by an answer that was actually reached. A force
quit, an OS shutdown or a logout that kills the app part-way through leaves it running, and an
update relaunch never asks at all. Nothing waits on a timer: a quit the webview cannot finish is
finished by pressing Quit again.

**Which quit gestures reach the handoff.** Only `app.exit` produces `RunEvent::ExitRequested`, so a
quit reaches the handoff exactly when it goes through a menu item this app owns. Two menus do, and
both route through one global menu-event router (`src-tauri/src/menu.rs`), registered once at the app
level because muda delivers every menu's events on a single channel — registering it per menu would
call `app.exit` twice for one Quit and the second exit would find the handoff already used:

| Gesture | Platforms | Reaches the handoff |
| --- | --- | --- |
| Tray → **Quit PiggerCode** | macOS, Windows, Linux | Yes |
| App menu → **Quit PiggerCode** / Cmd+Q | macOS | Yes |
| Window close / Alt+F4 / titlebar X | all | No quit at all — the main window hides; the tray brings it back |
| Dock → Quit, OS logout, OS shutdown, force quit | macOS | **No** |
| Taskbar → Close window, session end | Windows | **No** |

On macOS the app builds its own menu rather than using tauri's default, because that default ends in
muda's *predefined* Quit whose action is the native `terminate:` — it emits no menu event and offers
no `prevent_exit`, so it would skip the handoff entirely. The app menu mirrors tauri's default item
for item (About, Services, Hide, Edit, View, Window, Help, keeping tauri's own Window/Help submenu ids
so macOS still gets the window list and Help search), replaces only Quit, and takes its words from the
web UI like the tray (below), since macOS translates none of them. What macOS writes there itself (Enter /
Exit Full Screen, Emoji & Symbols) follows the Mac's language, among those of `CFBundleLocalizations`
(`src-tauri/Info.plist`). Windows and Linux get no
app menu from tauri at all, which is why the tray is not optional there: it is both their only Quit
and their only way to reopen a window that close merely hid. The tray itself is only the PiggerCode
mark, with no title and no status colour: a template image on macOS, and on Windows and Linux the
full-colour mark on a light tray or a white silhouette on a dark one (Windows reads the taskbar's
system mode, Linux the settings portal's `color-scheme`, unknown meaning dark); clicking it on any
platform opens its menu, built by one native builder (`src-tauri/src/tray/model.rs`
`build_menu_entries`) from one model whatever fed it:

- the title and, while the web UI runs, its status line (`label · detail` from `buildDesktopTrayState`);
- one row per background service on this computer (every relay, `listThisComputerRelayRows` — the same
  rows, in the same words, as the connection popover and Settings › This computer: Connected /
  Offline / Needs attention, a status dot — a text mark on Linux, whose AppIndicator menus draw no item
  images — and long names shortened in the middle). A desktop-managed service's submenu offers Open in
  PiggerCode, Start or Restart, and Stop (confirmed natively: complete session visibility is not proven); a
  service the user set up is shown read-only. Restart is the existing stop then the existing start;
  a pushed app-relay row's optional `activeSessionCount` adds the localized `labels.sessions`
  template (`Sessions: {count}`), including zero; absent/null makes no session-count claim;
- Open PiggerCode (⌘O), the Updates item when there is one, Settings… (⌘,), the **Start at login** check
  item (the same login-start setting, through `daemon.service.autostart.set.v1`), then **Quit PiggerCode**
  (⌘Q) and **Stop background services and quit**.
  Tray Quit, service mutations and the login toggle are disabled while a native service action runs.

The web UI pushes its localized labels (U14) for the tray and the macOS app menu (`labels.appMenu`), its
rows, the setting and the status task's params (`desktop_set_tray_state`), and again when the language
changes; the app menu is replaced when its words did. The native side persists labels, params, the Updates
item and relay names in `tray-state.json` under the app data dir, so menu-bar mode — including a login start that never ran a
web UI this session — speaks the app's language (English where a label is missing) and can read
`daemon.service.status.v1` through hsetup itself. It reads only while tray-only: on the pointer
reaching or pressing the icon (macOS, Windows; throttled to one read per 15 s) and on a 60 s timer on
Linux, which reports neither; an action's own re-read is never throttled. With the main webview
present, the same pointer callback emits `desktop_tray_refresh_requested` with
`{ "trigger": "tray-pointer" }` to that window, gated by the same native-owned 15 s interval and
last-refresh timestamp as pointer-triggered native reads. Native owns that admission; the matching
embedded UI must not duplicate it. The web UI answers through its existing inspection owner
(`desktopSetupCoordinator.refreshOnTrayPointer`), where an already-running inspection provides
the result. A row's
**Open in PiggerCode** picks that relay through `selectRelayDirectly`, registering it through the
profile owner (`upsertServerProfile`) first when the app has not saved it. The rows themselves have one owner: bootstrap's
`listThisComputerServiceRows` puts them in the `daemon.service.status.v1` result (`serviceRows`: relay,
state against that relay's own account, desktop-managed or user-owned, allowed actions); the web UI
re-judges only its own relay against the app's account, and the tray renders rows as received. A failed
service-inventory list leaves readable rows visible with no actions, because an unknown pin may
own that relay. CLI `daemon status --all` uses the shared serving selector and reports named
unreadable-definition failures rather than treating read errors as absent installations. A failed
read or action is said in the menu itself (a `⚠` row, retried on the next pointer event), never only
in a log. A second launch (`tauri-plugin-single-instance`, first plugin) opens the running app's window
through the same path as macOS reopen; the login item firing again (`--menu-bar`) is ignored. A
service the desktop installs (default-following or pinned) names the app in its launchd plist
(`AssociatedBundleIdentifiers`, from `PIGGERCODE_DAEMON_SERVICE_BUNDLE_ID`, which bootstrap passes on
every desktop `service install`, the CLI reads only on install and keeps on every rewrite, and a
terminal install never sets) so macOS Login Items shows PiggerCode; it does not change `managedBy`.
**Open PiggerCode** rebuilds the main window
from its `tauri.conf.json` entry (`"create": false`: the app creates it at start unless launched with
`--menu-bar`) and restores the regular activation policy. Destroying the last window raises an
implicit exit request, which menu-bar mode holds; only an explicit Quit ends the tray process, and it
follows the one login-start setting (D11-1): **on**, it leaves every service running — they and the
tray come back at the next login; **off**, it stops every desktop-managed service first, through the
same confirmed path as **Stop background services and quit**, and a stop that fails keeps the tray
alive with the failure shown so it can be retried; **unknown**, it leaves every service as it is. Once
the setting is known the item says which it will do (*Quit PiggerCode (keep background services
running)* / *Quit PiggerCode and stop background services*); unknown, it is the plain *Quit PiggerCode*.

The gestures marked **No** terminate the process without an `ExitRequested`, so the background service
is left exactly where it was — the same safe direction as a crash, and the reason the handoff never
stops the service on a path it cannot confirm. An `on-demand` service left running that way is stopped
by the next in-app quit, `piggercode daemon service stop`, or the settings control.

### What may repoint this computer's daemon

Moving an already-configured background service to a different relay originates from the **direct
Relay/Home action** and nowhere else. The user's durable selection target cannot carry that
meaning — it names their *default* relay, so any navigation-, notification-, deep-link- or
focus-driven server change that lands back on it is indistinguishable from the user choosing it.
So every direct choice goes through one operation, `selectRelayDirectly`
(`apps/ui/sources/setup/directRelaySelectionIntent.ts`), which records a one-shot in-memory intent
and then switches the connection. Its callers are the connection status control's relay pick, the onboarding `/setup`
saved-relay pick and custom-relay add, and Settings › Server's profile pick, Add (including a notification-prefilled form the person submits)
and confirmed Reset. The desktop setup lifecycle spends that intent exactly once — after the sign-in
detour when the chosen relay is signed out. Nothing is persisted: an unconsumed intent is simply
forgotten when the app run ends. Deep-link auto-add, notification routing and session
navigation keep the raw switch and record nothing, and so does group selection — a group names
several relays and cannot name one daemon target.

A relay change is not the only move: a daemon validated for a **different account** than the one
the app is on now loses this computer when the executor claims it with `--replace-existing`, whoever
set it up — the app's own service, a manual daemon, or a CLI signed in from a terminal with no
service at all. So an account move always asks, names both accounts, and says the other account will
no longer reach this computer; it is measured against the app's **current** account (signing out of
A and into C in one run still asks), and it is asked on an explicit "Connect this computer here" too
(`desktopSetupCoordinator.startSetup`). The executor is the enforcement point: **before any write** (before `server set` and
PATH exposure) it reads `auth status` for the target relay's saved credentials — the ones
`--replace-existing` would replace — through the same `target` invocation as the dry-run (the CLI resolves
the persisted profile matching `PIGGERCODE_SERVER_URL` and its credential directory), and when they are
validated for another account (`setupReplacesValidatedAccount`,
`@piggercode/protocol`, the one rule the app's early question also uses) it asks through the
`setup.accountConsent` prompt, answered by the app's one account question, and stops with
`account_consent_declined` when kept — the terminal's relay, credentials and service are untouched.
If the credentials read after `server set` belong to yet another account (signed in meanwhile), it
stops with `account_changed_during_setup` before pairing. That covers every fact the app could not see before the run:
an ambient read the relay did not answer (the coordinator also re-reads such facts before deciding),
a terminal signed in again since, or saved credentials of another relay. When the app already asked,
the run carries `replaceAccountId` for exactly that account, so only a different account is asked
again. The relay decision (`relayReconciliationConsent.ts`) is silent
only when the current facts prove the service is the app's own **default-following** installation,
sitting where the app last put it; its question names both relay hosts. A `pinned` service, or one
whose `targetMode` is UNKNOWN, is asked about — and the device-local "always move my
default-following service" preference cannot reach past either, nor past any account move.

**One daemon per relay ("Connect to {relay} too").** A computer may serve several relays, one
background service per relay (`piggercode daemon service list --json` / `daemon status --all`).

- **Inspection.** The ambient `daemon.service.status.v1` read reports, beside the default-following
  service's facts, `pinnedServices: { complete, coexistence, services[], unreadable[] }`: each pinned service of
  this PiggerCode home and ring, with `managedBy`. Each service is read through the same
  `daemon status --json` owner, scoped to that service by `PIGGERCODE_ACTIVE_SERVER_ID`,
  `PIGGERCODE_SERVER_URL`, `PIGGERCODE_DAEMON_SERVICE_TARGET_MODE=pinned` and
  `PIGGERCODE_DAEMON_SERVICE_INSTANCE_ID`.
  - Readable services are reported even without `pinnedServiceCoexistence`. `coexistence` exposes
    that capability only for offering/executing Connect too. `complete` is the single inventory
    completeness signal; a failed list returns an incomplete report, never "none".
  - One unreadable service is kept by name and marks the list incomplete; it is never erased and
    never read as "none".
  - The status owner also reports `runningManagedServiceCount` and `managedServiceAutostart`
    across the installed default-following service and every desktop-managed pin, before relay-row
    deduplication. The count includes each running target even when a pin hides the default's row;
    a known empty managed inventory is zero. The mode is known only for a nonempty inventory whose
    managed targets all declare the same mode, including stopped targets. Failed listing or an
    unreadable managed target makes both aggregates null; mixed/unknown modes make only the mode
    null. User-owned pins affect neither aggregate, even when unreadable. Per-service facts remain
    unchanged. UI consumers must use these aggregates for the global setting and quit visibility,
    treating missing fields as unknown; they must not reconstruct them from relay rows.
  - The CLI discovery owner classifies enumeration failures as `service_inventory_unavailable`,
    with a named diagnostic and the underlying OS error as its cause. Startup preflight, service
    install and self-update restart planning consume this same failure; only a missing directory
    (`ENOENT`) proves an empty inventory.
- **One selector.** `packages/cli-common/src/service/serving.ts#resolveServingThisComputerService`
  selects the eligible installed pin first, otherwise the available default-following service
  on that relay. Bootstrap's status rows and relay-targeted actions, and CLI relay-selection
  follow-up, consume it. Bootstrap supplies status/URL eligibility; CLI supplies its already
  relay-scoped installed inventory and retains its distinct multi-service conflict checks.
  `serviceRows[].serving` is the sole selected-target field.
  Row actions share the executor's installed/authentication prerequisites: a selected pin whose
  status reports no installation remains the serving pin but offers no action, and an
  unauthenticated installed service offers no Start/Restart (Stop remains possible when online).
  Rows deduplicate through the canonical comparable key using `comparableKeyOrNull`; a malformed
  relay URL is omitted rather than failing valid rows. The UI's `resolveThisComputerService`
  consumes that designation for readiness, the readiness proof, the move question, drift and
  Updates, row-first and with no filter of its own (a listed pin whose status says it is not
  installed is still that relay's service); a relay whose pin is listed as unreadable resolves to
  unknown, and the UI's list of this computer's services (quiet start, relay removal) is the rows.
  An unreadable or user-owned pinned winner never falls through to a default service.
- **One relay-state projection.** `resolveThisComputerRelayState` puts each relay row in one of
  three states: connected, set up but offline, or needs attention.
- **The question (N1).** A move that would take this computer's service off a relay it serves is
  always asked (Move / Connect … too / Keep), unless "Always move" was chosen. This holds for a
  direct pick, for a sign-in after adding a relay, and for an explicit "Connect this computer here".
  A move is silent only when nothing is taken off a served relay (a first setup, the same relay).
  An incomplete pinned list is never moved on silently, even under "Always move" (N5).
- **The offer.** **Connect to {relay} too** appears only when the capability is present, the list
  is complete, and the default-following service is installed on another relay.
- **Executor guards (N4/N5).** The executor reads its own CLI's list before the service preview.
  - A run that changes relay or installs pinned and cannot list services fails with
    `service_inventory_unavailable`; a same-relay default-following converge proceeds.
  - A pinned run on a CLI without `pinnedServiceCoexistence` fails with `cli_capability_missing`.
  - A default-following run whose target relay already has a listed pinned service here (readable
    or not) fails with `relay_has_own_service` before `server set`.
  - The status read reports any failed list as an incomplete, empty inventory, never `null`.
- **The executor.** The answer runs `setup.thisComputer.v1` with `serviceTargetMode: pinned`, which
  performs every step except `server set`.
  - After consent, the relay gets one saved CLI profile, reused or added with
    `server add … --no-use`, never selected. Every later command is pinned to that profile id, so
    `--all` paths and a later `server use` of the URL see the same identity.
  - The install stamps the definition `PIGGERCODE_DAEMON_SERVICE_MANAGED_BY=desktop`.
  - The persisted selection and the default-following service are untouched.
- **Only desktop-managed services are driven.** Only `managedBy: desktop` pinned services are
  started, stopped or given a login-start mode by the app. A pinned service the user set up is shown
  in "this computer" status but never driven: the move policy returns `leave_user_service` and
  no relay convergence is launched for it. An explicit Settings CLI-choice action can still change
  this home's command line through the bounded `cliOnly` intent described above.
- **One login-start setting governs every app-managed service.**
  - A pinned service is installed with the default-following service's autostart mode.
  - `daemon.service.autostart.set.v1` and `daemon.service.stop.v1` act on each managed service and
    prove the result. One bootstrap helper enumerates targets before mutation, attempts and
    re-reads each even after a failed command, then reports all unconfirmed named failures. A
    re-read proving the requested state confirms success despite a command error. Unreadable managed
    services are named with `pinned_services_unknown`; a missing default service does not block
    a pinned service's login-start setting.
  - `daemon.service.start.v1` starts each target independently and returns per-target outcomes. A
    broken default service does not block the relay's own service.
  - The task fails when the default-following service failed and this run started nothing; an
    already-running service does not count as started (N3).
  - Settings › Start shows every failed target's reason.
  - The on-demand quit stops them all with no extra question; only the pre-existing sessions
    question remains.
  - The quiet start also runs for any stopped managed service. It never runs beside a setup run the
    coordinator is launching or running (`isSetupActive`).
- **Removing a relay in Settings.**
  - If a desktop-managed service serves the relay, the confirmation says this computer disconnects,
    and names running sessions when the app can see them.
  - On desktop, `daemon.service.relay.disconnect.v1` always runs, deciding from this computer's
    own inventory (N2); when nothing serves the relay it does nothing. It uninstalls the service
    (`daemon service uninstall --instance <id>`, proven by listing again) before any credential or
    profile is removed, and the removal stops if the uninstall fails.
  - When the app could not see every service here, the confirmation says this computer *may*
    disconnect.
  - R10-1: the disconnect resolves only an already-installed CLI and never acquires one. With no
    installed CLI, or one below the setup floor, there is nothing the app set up, so the relay is
    removed. When a CLI at the floor cannot list its services, the removal asks one explicit
    "Remove anyway" question, saying this computer's service for that relay may keep running. If
    the app knows its own service serves the relay, it keeps the relay.
  - A service the user set up is left in place and the confirmation says so.
- **CLI update.** `cli.update.v1` restarts and proves every running service daemon of this home and
  ring through the shared `planServiceDaemonsRestartAfterCliUpdate`. It names any relay service it
  could not read.

"Keep it as is" is remembered on this device for the daemon it was said about — its relay and
validated account — through the same device-local settings owner as "always move". While the daemon
still has that identity, relaunches and later reconciliations neither ask again nor show the setup
panel; the drift card ("Connect this computer here") is the way back. A daemon that moves or signs
in as someone else is a new question.

Every blocked setup state also offers **Continue without this computer**: the panel steps aside
through the same decline path a "keep" answer takes, nothing claims ready, and the next launch tries
again. A stopped service that is otherwise the app's own — on-demand after the last quit, or at-login
and stopped by something else — gets the same quiet start with nothing on screen; only a service
that still does not converge afterwards reaches the executor.

### Desktop setup never blocks the app

After sign-in, and on every relaunch, the desktop app opens straight away. Setting up this computer
runs beside it and never holds accounts, other machines, sessions or settings behind it.

- **One lifecycle, at the shell.** `DesktopLocalSetupRuntime` (`apps/ui/sources/setup/`) is mounted
  once by the root layout for an authenticated desktop window (never in the pet overlay, never
  before sign-in). It drives `useDesktopLocalSetupGate` — inspection, the quiet start,
  reconciliation, the executor and the readiness proof — whichever route the app opened on, so a
  cold deep link into a session or Settings gets the same app-open work as the Home. Sign-out
  unmounts it.
- **Presentation on the Home.** `DesktopLocalSetupPanel` presents the setup surface (the setup
  mark, one status sentence, Retry or Update, Continue without this computer, Details) as a blurred
  veil over the Home content area only. The sidebar, header chrome, navigation and every other
  route stay usable, and "Continue without this computer" takes the veil away for this run. It owns
  no state: leaving the Home never pauses setup, and returning shows the same run. It never takes
  keyboard focus; its sentence is announced through a polite live region.
- **Consent** is asked by the operation that needs it, as the existing focused alerts; declining
  leaves the daemon untouched and the app usable.
- **Fails closed.** Readiness still needs converged facts and one successful read-only machine RPC.
  Until then this computer is not declared ready, and the panel says why. A failed first setup is
  never silently optional: the panel stays, and setup runs again on the next launch.
- Starting a session on this computer before it is ready uses the existing entry: with no machine,
  `/new` shows the getting-started guidance whose "Set up this computer" opens
  Settings › This computer.

### One device, two windows

The desktop app runs two webviews, the main window and the pet overlay, and each loads its own store from storage
when it starts. `startDesktopLocalStateSync` (`apps/ui/sources/desktop/window/desktopLocalStateSync.ts`), started by
the root layout's first render in every desktop window, keeps their device-local state the same: when a window's
local settings or local pet library change, it sends what changed, key by key, on the Tauri event
`desktop_local_state_changed`, records the same per-key delta (including `null` tombstones for removed local pet
sources) in the native process's in-memory ledger (`desktop_record_local_state_changes`), and every other window
merges live events into its own copy in memory only (`replaceLocalSettingsFromOtherWindow`,
`replaceLocalPetSourcesFromOtherWindow`; merged settings that do not parse and pet entries that do not read are
ignored rather than reset or cleared). A newly created or rebuilt window (`pet_overlay` on first pet selection, or
`main` reopening from menu-bar mode) reads that ledger once on startup (`desktop_read_local_state_changes`) while
skipping any key the window already edited or received live, so a window opened later still catches up despite
WebKit's cross-webview `localStorage` isolation without overwriting concurrent edits. A window writes storage only for
its own changes (the announcing window already saved its), and that save carries everything it has taken.

### Where the pet comes from

The app ships no built-in pets (removed in app 0.3.54; before, five came bundled and one stood in whenever the chosen
pet could not be shown). A pet comes from this device's library, a Codex pet imported through the daemon and served by
it (Settings › Pets › Detect Codex pets › Use on this device), or, where the relay enables pets sync, from the
account's library (`accountPetsSync`, hydrated during `bootstrapSync` and `snapshotRefreshOnResume`). This device's library lists every pet saved here for the active relay, each with the machine that
serves it. Settings detects on this computer's machine in the desktop app (elsewhere, or when this computer has no
machine on the relay, on the relay's first online machine). A detected pet keeps the machine that found it for its
preview and import, and a pet is forgotten on the machine that holds it. A built-in choice saved by an older app still parses
and shows no pet (`resolveSelectedPetPackage`). The spritesheet loads through `usePetSpritesheetSourceResult`, and a surface shows the
pet, its press target and its bubbles only once it has loaded: an invisible pet must not take presses. Each window
keeps what it loaded by pet and digest, so a rebuilt selection with the same content does not blank the pet. The
daemon takes one preview read per `readPreviewAssetMinIntervalMs` for all callers, so a read refused as
`rate_limited` asks again after that interval, within one machine RPC's budget. Each attempt waits for the transport
to settle (every step of it is bounded), so a surface has one read of its pet in flight. A read that got no answer (the
daemon's connection dropped, a timeout) or a transient server/daemon gate failure (`internal_error`, `408`/`429`/`5xx`,
or an uncached `/v1/features` probe timeout) is asked again, 5 s to 2 min apart because one answer can be a couple of MB on a link
that has just failed, until it loads or nothing shows that pet any more; permanent answers (`not_found`, `invalid_request`, `404`)
stay final until the selected pet changes or the window restarts. On the desktop the overlay window resolves, loads
and draws the pet from its own copy of the selection. While the main window is open, the main window is the sole
writer of `sync_desktop_pet_overlay_state` (native ignores overlay-originated syncs while `main` exists) and listens for
`desktopPetOverlayPetAvailability` so the overlay stays click-through (`inputLocked`) until its spritesheet is visible.
When the app enters menu-bar mode (`Cmd+Q` with Start at login on) or starts at login with `--menu-bar`, an enabled
desktop pet overlay stays on the desktop (with `NSWindow.hidesOnDeactivate = false` on macOS) and drives its own
placement, activity bubbles, and click-through policy until `main` returns; if signed out or disabled once settled, the
standalone overlay releases its webview cleanly, and `shutdown.rs` / `menu_bar.rs` key quit handoff off `main` presence
so tray Quit never blocks on `pet_overlay`. Clicking the pet or a session bubble in menu-bar mode rebuilds `main` and
delivers any pending `targetSessionId` (`desktop_pet_overlay_take_pending_show_main_window_request`). Right-clicking
(or `Ctrl`-clicking on macOS) the pet opens a native OS context menu (`desktop_pet_overlay_popup_context_menu`) offering
**Close pet** (`desktopPetOverlayEnabledOverride: 'disabled'`), unconstrained by the compact mascot window bounds. It does not park an active loading window offscreen:
WKWebView suspends the timers of a window parked offscreen (measured on macOS 26.5), so a parked overlay could not ask
again and its pet would not come back (app 0.3.54 and 0.3.55 did park it). The main window does not load the
spritesheet itself: two windows reading together would refuse each other at the daemon.

## Local state and configuration

```mermaid
graph LR
    subgraph "~/.piggercode"
        direction TB
        settings["settings.json<br/><i>profile, onboarding</i>"]
        access["access.key<br/><i>encryption keys</i>"]
        daemon["daemon.state.json<br/><i>PID, port, version</i>"]
        logs["logs/<br/><i>CLI/daemon logs</i>"]
    end

    subgraph "Environment Overrides"
        direction TB
        E1[PIGGERCODE_HOME_DIR]
        E2[PIGGERCODE_SERVER_URL]
        E3[PIGGERCODE_WEBAPP_URL]
        E4[PIGGERCODE_VARIANT]
        E5[PIGGERCODE_DISABLE_CAFFEINATE]
    end

    E1 -.-> settings & access & daemon & logs
```

Local state lives under `~/.piggercode` (or `PIGGERCODE_HOME_DIR`):
- `settings.json`: onboarding and profile settings (validated/migrated).
- `access.key`: local key material for encryption/auth.
- `daemon.state.json`: daemon PID + control port + version.
- `logs/`: CLI/daemon logs. The process logger keeps the newest 10 MiB of its own file readable: at 20 MiB it
  rewrites the file in place to the newest whole lines (the window is the bug-report artifact limit). When a
  logger starts it prunes the top-level `.log` files: by default the newest 50 daemon, 200 session and 20
  crashed-session logs stay, and the oldest others go until the folder is within 1 GiB. The 1 GiB pass never
  removes the current log, the logs of live processes or crashed sessions, or the daemon service's stdout/stderr
  files (`daemon-service.*.log`, kept open by launchd), so these can take the folder past the budget. The
  50-daemon-log count protects only the starting daemon's own log (`utils/logs/logRetention.ts`).

Settings reads and updates share the parser, migrations and derived-field normalization in
`persistence.ts`. Read-only `readSettings()` callers keep a warning and defaults when loading
fails. Under the settings lock, `updateSettings()` uses the same loader without that fallback:
only `ENOENT` permits initialization from defaults. Other read, parse and migration errors reject
before the updater or the temporary write runs, so an unreadable `settings.json` is never replaced
by defaults.

In current development source, protected local files and MCP runtime
configuration use the shared Windows ACL boundary in
`packages/cli-common/src/fs/windowsProtectedAcl.ts`. It grants only the current
user and SYSTEM access and verifies the resulting ACL. Its PowerShell children
use the selected Windows PowerShell installation's own modules, with a
child-only `PSModulePath`; the launching shell's environment stays unchanged.
Both ACL scripts terminate on errors, and malformed inspection output retains
bounded stderr diagnostics without including stdout.

Configuration lives in `src/configuration.ts`:
- `PIGGERCODE_SERVER_URL` and `PIGGERCODE_WEBAPP_URL` override defaults.
- `PIGGERCODE_VARIANT` and `PIGGERCODE_DISABLE_CAFFEINATE` control behavior.

### Connected Agent storage (0.2 development)

The connected-services materialization owner resolves durable account or pool
homes through the existing home resolver and updates their managed files in
place. Claude and Codex use account/pool homes. Shared state uses the existing
state-sharing descriptor; isolated state stays local to that binding.
Configuration inheritance remains a separate policy. Discovery probes and other
temporary materializers retain disposable roots.

Codex lets one process at a time write a conversation, by a lock in
`thread-writer-locks` of its home. Accounts share the conversations, so that
folder is shared too: a conversation open in one terminal can only be read in
another one, whichever accounts they use, until the first is closed.

Direct linking recovers a connected-service runtime snapshot only from a marker
for the same Agent and native conversation. A matching working directory does
not authorize borrowing another Session's binding or materialization identity,
including when refreshing an existing link. Exact-conversation recovery remains
valid across working-directory changes. Historical identities are retained:
their stored shape does not identify a donor, so linking does not blindly remint
them or move private state.

When isolated history is imported into shared state and the same file already
exists with different bytes, the existing importer preserves the destination and
saves the incoming version under a `.happier-import-*` name. This preserves both
versions but does not merge divergent conversations or make the incoming version
authoritative at the original path.

Resume preparation imports declared state from the previous root through the
existing preservation owner. Legacy per-session roots may contribute their
declared private state; moving an isolated Codex conversation between durable
account homes imports only that resumed conversation, not the other account's
history or memories. Adoption alone does not authorize deletion. Legacy
Run cleanup requires explicit ephemeral retention; resumable and unidentified
hashed roots are kept. The cleanup scheduler checks actual runtime registrations
before deleting live Run homes, including pending cleanup after release. Session
reference lookup remains current-server scoped; retaining an unidentified root
does not establish that its original Run can resume. Both ordinary and archived
Session references protect retained history; an unreadable or incomplete listing
defers deletion rather than supplying partial deletion authority.

Managed Codex app-server startup records the account whose access token was
actually applied. Connected-account reset-credit reads use the daemon's current
selection, not the launch home's credential; native sessions use their native
home's auth store without invoking the connected-account refresh bridge.
The daemon prepares managed credential projections;
live runtime application verifies that preparation without becoming another file
writer. Refresh distribution checks pool generation and credential revision
inside the existing materialization lock.

### Subscription logins: one managing machine, native token ownership (CLI 0.3.42)

Subscription logins (`isConnectedServiceSubscriptionLogin`: `openai-codex`, `claude-subscription`)
carry a refresh token that rotates on every use, so a second holder invalidates PiggerCode's copy.

- **Fresh authorization only.** `connect` OAuth and device-code flows and every app login write
  `oauth.raw.credentialOrigin = 'fresh_authorization'`; rotations, Claude's organization lookup and
  read-backs keep it. The refresh owner refuses to rotate, and spawn refuses to launch, a subscription
  login without it (reported as reconnect-required). Importing a native login was removed: it shared
  the native client's refresh token. Connecting the same provider account under a second profile is
  refused, and so is a login whose provider did not name its account, since a second enrollment of it
  could not be recognized (`findConnectedServiceEnrollmentConflict`, CLI and app stores).
- **One managing machine.** The account setting `connectedServicesManagementV1`
  (`managingMachineId`, `poolsPaused`) names the only machine that refreshes, reads usage of and
  launches with subscription logins. The daemon's `ConnectedServiceManagementAuthority` decides,
  and only after the relay confirmed the settings on the current connection (start, every
  reconnect). `refreshOauthBinding`, the quota tick and group probes, every spawn path, preparing an
  account switch of a running session (`materializeSessionConnectedServiceRuntimeAuthSelection`, both
  manual and automatic) and capability probes consult it (recovery-credit spending too); processes
  other than the daemon refuse subscription logins. Each launch, and each switch to another login,
  reads the settings and the machine inventory again (`decideLaunch`) and needs pools not paused and
  every known machine on CLI ≥ `CONNECTED_SERVICES_MANAGEMENT_MIN_CLI_VERSION` (an unreadable or
  unorderable version counts as outdated). That read decides also before the daemon's first relay
  connection, when the inventory has this machine as one in use: a typed start that found no daemon asks
  the one it started within a second, which may be before that daemon has registered the machine again.
  Renewing the login a session already runs on through the same binding (same profile, or same pool and
  active member) is refresh work and continues while pools are paused. A daemon running without its
  refresh owner (connected-service refresh turned off) does no subscription-login work at all
  (`refresh_owner_unavailable`): nothing would hold a login, read a client's rotations back or refresh it,
  including for a terminal reattached after a restart.
  The app changes the managing machine and the pause switch with one foreground read of the settings
  and one write of that key alone against the settings version read (`sync.updateAccountSettingOnce`,
  the settings engine's `exclusiveUpdate`; every other stored key goes back as stored, queued edits of
  other settings stay queued, and settings runs take turns so no response lands over a newer one; a queued
  sync submits the tab's edits as they are at its turn, and its commit keeps whatever differs from the
  submission in the persisted queue or in the tab's live edits). An exclusive update does not start while
  the active relay differs from its account scope's server (a relay switch in progress). A
  manager change also reads the connected accounts (refused while a
  subscription login is connected) and the machines, resuming pools reads the machines (refused while
  one lacks support), each machine decrypted by that read (`readMachinesOnce`); a failed read, an
  unparseable answer, a changed server scope or a version conflict writes nothing, and nothing waits
  for the relay to come back. The setting is never queued (`ONE_SHOT_ACCOUNT_SETTING_KEYS`): a queued
  value is never written or shown and is dropped with the next commit. Probe homes carry no refresh
  token.
- **Usage reads.** The managing machine reads each enrolled account at the provider's minimum
  interval (Codex 5 minutes, Claude 30 minutes), counted from the last read it made even when
  storing that reading failed. A snapshot's `staleAfterMs` only says when its numbers count as old
  on screen. An app with the meter on screen re-reads the stored snapshot every 30 s. A refresh
  stores a request on the relay, which forces a read each round until a reading reaches the relay,
  then asks the managing machine to run its round now (`daemon.connectedServiceQuota.refresh`). The call carries no account: it only brings
  the stored request forward, and answers once the round's readings are stored. If that machine
  cannot answer, its next regular round serves the stored request and the app's reads continue.
  The renewal round covers the logins a session or run is on. A login nobody runs on is renewed by
  its usage read: first, when its token runs out within the refresh window or already has
  (`near_expiry`, through the same refresh owner). An expired token is never sent: the provider
  refuses it, and enough refusals count as a dead login. So while a renewal fails for a passing
  reason, the usage stays as it was and the next round tries again. Such a failure is told to a
  person only while a session is on that login; one that needs a new sign-in always is.
- **agy usage.** agy keeps its own Google login, so it is not a connected service and PiggerCode
  never reads its token. While an agy session runs, its follower takes the account's limits from
  agy's status payload and hands them to the daemon (`POST /agy-account-usage`), at once when the
  numbers change and otherwise once a minute. The daemon keeps each account's last reading in
  `agy-account-usage.json` in the server's state directory (email, plan, four limits, reset times,
  observed time). The app reads them machine by machine with `daemon.agyAccountUsage.read`; a machine
  without end-to-end encryption refuses, so none of this reaches the relay. On Linux, further Google
  logins are folders in `~/.piggercode/agy-accounts/<name>`, each a separate `HOME` for agy, started
  with only the environment it needs so that no keyring or API key leads it to the main login. Other
  platforms can keep agy's sign-in in a keyring that `HOME` does not separate, so they list the real
  home's login alone. Nothing starts agy on its own. The page's refresh button starts the official agy
  once on that login, in its own tmux server, a private empty folder and with no prompt, waits for its
  status (15 s at most), and stops it.
- **Adding an agy login** (`daemon.agyAccountLogin`, Linux, end-to-end encrypted machines only). The
  app's "add Gemini" starts the official agy in a new folder `agy-accounts/.adding-<name>` (a dot
  name is not a login, so the page does not list it yet), in its own tmux server with the same
  environment as the refresh, picks Google sign-in and hands Google's address to the app, which opens
  it. The person pastes the code Google shows (or the whole address it came back to); the daemon types
  it into that agy. Once agy's token file exists (checked by its presence only: nothing opens it) agy
  is stopped and started once more on the folder, as the refresh button does, to see which Google
  account signed in (within what is left of the step's 20 s; the relay forwards a machine RPC for
  30 s). One Google account is listed once: an account that is already an added login replaces that
  login's folder under its name (signing it in again, `replaced: true`); the main login's own account
  is refused (`account_is_main_login`, nothing kept), since agy signs that one in itself; a new
  account, or one agy did not show in time, takes the new name. (Once the real home has joined the logins,
  below, its account is an ordinary added login, so signing it in again replaces that login.) The reading is stored as that
  login's. Starts pick their names one at a time, and one attempt's submit,
  cancel and lifetime run in turn. A paste with no code types nothing and leaves the attempt open; a
  code agy does not sign in with, a cancel, an attempt left open for 15 minutes, or the daemon stopping
  ends agy and removes a folder that never signed in (one that did is kept); a stopped daemon's
  unsigned `.adding-*` folders go at the next start.
- **Removing an agy login** (`daemon.agyAccountLogin` `remove`). An added login's folder is renamed to
  `.removing-<name>-<id>` (it leaves the list at once) and deleted; a login that is a link loses only
  the link (removal never follows a link: a link is `unlink`ed, only a real folder is deleted
  recursively). Its stored reading goes too. The main login (the real home's) cannot be removed while
  it is listed. Adding, replacing and removing run one at a time; leftovers of a removal go at the next
  start.
- **The real home joining the logins** (owner 2026-11-28: every login is equal). Once, at daemon start on
  Linux with agy installed and the namespace working, the real home's login joins the list as an
  ordinary login: `agy-accounts/<next free name>` becomes a link to the real home, its stored reading
  moves to that name, and the empty marker `agy-accounts/.home-adopted` is written (also when the real
  home has no login but others are listed). On a machine without any login nothing is written: agy asks
  for the sign-in in its first session, on the real home, and that login joins at the next start. If a
  login is added in the app first, the marker is written then. Nothing is moved, so a session already
  running on the real home keeps its files.
  From then on the real home's own login (`default`) is never listed, read, chosen or fallen back to:
  every session runs in the namespace on a listed login (binding the real home's own files over
  themselves for the joined login), and removing that login removes its link only, so it stays
  removed; a later sign-in made by hand in the real home is ignored. A daemon that stopped between the
  link and the marker finds the link at its next start and only writes the marker. Off Linux, or where
  the namespace does not work, nothing joins and the real home stays the machine's one login. The
  usage read answers `canAddLogins: true` on a Linux machine with agy, so the app offers "add" even when
  no login is listed.
- **Choosing an agy login for a new session** (Linux for any login but the default). The daemon is the
  only decider (`agyAccountBroker.ts`). Before agy starts, the runner asks it (`POST /agy-account/launch`,
  with the session's model) which login to use. A session started with a chosen model goes only to a login that
  offers it, here and when it moves: on another one agy starts its default model and says so only in its own log.
  `agyLoginModels.ts` is the one record of what `agy models` lists on each login, kept while the daemon runs. A
  choice asks agy on the logins that have no list and, while no list has the model, on those whose list is older
  than the quota freshness; the model picker shows the models of all usable logins together and asks again after a
  day, or on refresh. A login agy did not answer on counts only while no other is known to offer the model. When agy
  answered on every login and none offers it, a new session is refused before it exists ("No Gemini account on this
  machine offers the model …"); one that exists starts on agy's default model. Each login has its own metadata file in
  `.agy-accounts-meta/<id>.json` holding a unique `loginUid` instance token, its directory-entry `dev:ino`, and its
  integer `priority` (`daemon.agyAccountLogin` `set_priority`, default `0`, omitted on disk when `0`; larger integers
  are higher priority). The daemon ranks the machine's logins with the pool's
  `selectConnectedServiceAuthGroupCandidate`, policy `expiry_first` with `orderByPriorityFirst: true`: non-exhausted
  (`> 0%`) logins are ordered strictly by higher `priority` first (even when `<= 5%`), and within the same `priority`
  healthy (`> 5%`) logins come before low (`<= 5%`) ones, ordered by the shortest window
  (`preferenceWindow: 'shortest'`, then highest remaining `%`; Codex and Claude keep `preferenceWindow: 'shortest'` too
  for session auto-allocation). Each login is a
  synthetic pool member and its stored agy reading a quota snapshot for the session's model group: Gemini
  models (and no model, agy's default) count `gemini-5h`, `gemini-weekly` and, for an Argon model,
  `gemini-argon-wtu-weekly`; Claude and GPT-OSS models count `3p-5h`, `3p-weekly`. Within the same priority tier, a
  login under 5 % in a relevant window is picked only when no same-priority login has more; one that is out is never
  picked; one never read is picked last within its priority tier. A reading is stale when it is older than the pool's quota freshness (5 min by default;
  a login that is out keeps its reading until its reset), or when a relevant window has reset since it was
  taken (plus 30 s); stale logins are read first with the refresh probe, in parallel, one read per login
  at a time, and a failed read backs off 30 s, doubling to 10 min. A login with a live session has a fresh
  reading (the follower reports at least once a minute), so it is not read again. A launch that has
  chosen but not reported yet counts against its login (the floor's worth each), so launches that start
  together do not pile onto one login. If nothing can run the model, the login that recovers first is
  chosen. A daemon that does not answer means the default login, as before, until the real home has
  joined the logins. After that nothing falls back to the real home: while no login can run a session, a start or a
  reopening is refused in words before it has a process (`validateSpawn`). To one that got that far the daemon
  answers `ok: false` (`no_usable_login`, or `namespace_unavailable` when the namespace stopped
  working), and the session does not start, saying why (also when the daemon does not answer).
- **Running agy on another login.** The default login is agy as before. Another login runs in a private
  user and mount namespace: `unshare --user --map-current-user --keep-caps --mount sh -c <script> sh
  <login folder> agy …`, where the script bind-mounts the login's token file over
  `~/.gemini/antigravity-cli/antigravity-oauth-token` and its `.config/antigravity` folder over the real
  `~/.config/antigravity`, then `setpriv` drops the capabilities; `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` (with
  `DBUS_SESSION_BUS_ADDRESS` unset) tells agy to read and write that token file directly without probing or sharing a
  desktop D-Bus keyring. `CLOUD_CODE_URL`, `AGY_LLM_GATEWAY_URL` and `AGY_ADC_AUTH` are left out: they send the login's
  token elsewhere or put another identity in its place (`agyAccountNamespace.ts`). Transient `agent_state: "authenticating"` during startup `TrySilentAuth` / OAuth token refresh
  is given a 10 s grace window (`AGY_SILENT_AUTH_GRACE_MS`, because agy's `AuthModel` renders its sign-in menu on
  the initial frame before `TrySilentAuth` completes), so silent token refresh never falsely blacklists a signed-in
  login as `needs_sign_in`. `HOME`, the rest of the environment and the working
  folder stay, so the conversations (one store, the real one), settings, tools and `ssh`/`git` are the
  default login's; `sudo` cannot work inside (shown in the app as `sudoUnavailable`). Where the default
  login never signed in, an empty token file is created as the mount point (agy reads it as "not signed
  in"; nothing is written to it). A machine whose kernel or tools cannot run the namespace, and a login
  folder without a token, leave that login out of the choice with a reason (`namespace_unavailable`,
  `login_incomplete`, answered with the launch choice and logged); they are never silently replaced by
  another login. Adding a login on such a machine is refused before Google's sign-in (`namespace_unavailable`). Only
  a working namespace is remembered: after a refusal the machine is asked again, so lifting the limit needs no restart
  of the daemon. A usage report carries the login (`accountId`), the runner (`runnerKey`) and which agy
  process of it reported (`childEpoch`): the daemon files it under that login and drops a report from a
  process older than the newest one of that runner. The session metadata `agyAccountId` names the login
  the current agy runs on and is written once agy showed its first state.
- **Moving a running agy session to another login** (`agyAccountSwitcher.ts`, the agy provider's
  `switcher` on `runNativeTerminalSession`, which stays provider-neutral). The runner reports to the daemon
  (`POST /agy-account/session`, `signals`, on change and every 5 s): its login and process, the model and
  conversation agy shows, and whether a turn was refused because the quota is used up: agy's notice on its own
  pane's current screen above the input box (`tmux capture-pane -e`, `readAgyLimitNotices`), in the words of agy
  1.6.1 and later ("You've reached your … quota limit") or in the service's ("Individual quota reached", "5-hour
  usage limit reached", …), which older versions, a reopened conversation and `agy acp` give. A refusal is known by
  the end of agy's `Error ID`, the same wherever its conversation is shown again, so a session counts each once;
  what is on screen when agy first shows a conversation, started with it or opened in the terminal (`/resume`), is history,
  unless the menu opens there that agy 1.6.1 and later opens for a new refusal only (on a low terminal it leaves only that
  id of the notice). The runner reads the screen first and agy's state right after it: agy writes that it goes to another
  conversation before it draws it, so the history of the next one is never taken for a refusal of the last. It is cleared
  by any input after it, a model or conversation change (unless that menu is still open: only the name of the
  conversation came later), or a switch. The daemon decides, from the stored readings of the session's model
  group: exhausted (a window at 0, or the notice) moves the session to the best other login by the launch rule, while
  an early move under 5 % (`low`) only moves to a login of at least the current `priority` with more than 5 % (never
  soft-switching down to a lower-priority backup login). When an auto-assigned session (`!assignment` or
  `assignment.mode === 'auto'`) is running on a lower-priority fallback login and a strictly higher-priority usable
  login recovers above 5 % (re-probed once after its exhausted window's `resetAtMs + 30 s` without continuous idle
  polling), the daemon requests a switch back (`reason: 'priority'`, no continuation prompt); all automatic moves obey
  `maxSwitchesPerSessionHour` (the pool default) per session and hour, counted by the daemon. When no login can run the model it answers `all_exhausted` with the earliest reset; the logins
  are read again after that reset (plus 30 s) with the same backoff, and the first to recover decides: the
  session's own login recovering clears the banner (and the runner types the continuation once if the turn
  was cut off and nothing was typed since, after closing agy's quota menu with Escape: the menu takes what is typed,
  and its first answer can be buying a larger plan), another one gives a switch request. What the continuation says, or
  that there is none, is the account's setting (`usageLimitContinuation`, below). A session whose login
  left the list (removed, or the real home's own login after the real home joined the logins; a folder
  that cannot be read just now does not count) is moved the same way, to the best login known without
  reading any (reason `removed`, no continuation), and stays where it is while there is none.
- **When the runner moves it.** Only when agy is idle (`agent_state` idle, no confirmation pending), the
  conversation id is known, nobody typed for 5 s (tmux's client activity; unreadable means no), and
  agy's input box (read from the pane with its colours: the grey placeholder is empty, other text is a draft)
  is readable and empty. Background tasks (`task_count`) do not move it by themselves: the app's
  `agy.accountSwitch.confirm` session RPC skips only that check. Right before stopping agy it asks the
  daemon whether the request still stands (`confirm`). Then the runner stops agy, waits for its exit,
  removes its state file, and starts agy on the target in the same pane with `--conversation=<id>`
  (and `--prompt-interactive=<continuation>` only when the turn was cut off by the limit). The session
  is held while this runs, so the old agy exiting does not end it; a stop from the app wins over a move.
  A target that does not show a state is reported (`target_failed`, its login rests for the pool's
  cooldown) and the old login starts again on the same conversation; if that fails too the failed
  terminal stays on screen until the user closes it. The app's banner is the metadata
  `agyAccountSwitchV1`, and per-session account assignment (`agyAccountAssignmentV1`, updated live via
  `agy.accountSwitch.assign` or persisted on stopped sessions for reopen) prefers the assigned login while
  it stays at or above 5 % remaining, falling back automatically when exhausted or under 5 % and holding
  `handledAssignedAtMs` so a fixed-account fallback does not bounce back until a newer manual assignment
  arrives or the fallback itself drops under 5 %.
- **Moving a running Codex or Claude native-terminal session across connected accounts** (`terminalConnectedAccountBroker.ts`,
  `terminalConnectedAccountSwitcher.ts`, `POST /terminal-account/session`). Connected subscription profiles carry an
  optional integer priority in `AccountSettings.connectedServicesProfilePriorityByKey` (`default 0`, larger integers
  higher priority). Launch selection (`chooseLaunchSelection`) and runtime signals apply the same strict priority-first
  ranking (within equal priority: `> 5%` adequacy -> `5h` earliest reset -> highest remaining `%`), `< 5%` no-downgrade
  guard, auto-return to recovered `> 5%` higher-priority profiles (`reason: 'priority'`), anti-ping-pong
  `handledAssignedAtMs` stickiness on fixed assignments, and deleted-credential failover across connected profiles
  (`openai-codex` / `claude-subscription`), while `terminal.accountSwitch.assign` and
  `terminal.accountSwitch.confirm` drive manual switching and D9 background-subprocess confirmation (a command the CLI
  still runs for the user: both CLIs cut one off from their terminal, while their helpers, such as the MCP servers Codex
  starts again for each new conversation, stay in it; one `ps` list tells, and when it cannot be read the user is asked).
  Both forward switches and `target_start_failed`
  rollbacks execute a symmetric 2-phase `prepare_switch` -> `commit_switch` handshake so the daemon's
  `sessionRegistry`, `runtimeTargetBindings`, and `connectedServiceMaterializationIdentityV1` always match
  the active pane child. A rollback never targets a profile cooling down after a failed start (the target that
  just failed included); with none left the session fails as `no_usable_account`. While the relay does not say which
  accounts there are, or whether this machine may use them (it is being restarted, the network is gone), nothing is
  decided about a running session (`accounts_unreadable`): it keeps its account and any switch the user asked for, and
  asks again with its next signals. A start has no account to keep: it goes on without the list it could not read.
  When a turn is refused because the
  account ran out, the account's quota is read at once instead of at its next regular read, and the CLI started on the next
  account, or the same one once its quota is back, is told to go on where it left off: with the standard sentence, the
  account's own one, or not at all when it chose to go on by hand (`AccountSettings.usageLimitRecoverySettingsV1`,
  `resumePromptMode`; the daemon decides, `usageLimitContinuation`, and leaves the field out of its decision; the runner is
  then done with that limit, also while the dialog that told of it stays open). Codex tells of a refusal in the
  conversation's own rollout file (`codexTurnRefusals.ts`): the record that ends a turn keeps its error, with one code
  whatever the screen says, and when it was. Those from before the runner last saw another conversation in the terminal are
  the history of one opened there (`/resume`); a later one counts, also in a conversation begun there (`/new`) that the
  runner sees only afterwards. What was refused while another Codex had the conversation open is that one's, also when it
  was closed there since. Codex shows an input box, or asks something, only in a conversation that no other one has open, and
  keeps it to itself for as long as it shows it: the runner reads the screen until it sees that, twice when it does at the
  first look (a Codex that starts draws the box some milliseconds before it says that the conversation is open elsewhere),
  and from then on a refusal is this terminal's. That the screen does not say so proves nothing: `esc` and `^t` hide it.
  Claude's refusals are read from the pane's screen (`inspectClaudeTerminalScreen`), where what a reopened conversation
  shows first is its history. A target gets 15 s to start; a Codex that still runs with its input box shown then has
  started, only its conversation takes long to read.
- **No machine CLI login for Codex and Claude** (owner's decision, 2026-12-14; `isTerminalSwitchAgentId`). Every
  Codex and Claude launch runs on one of the account's PiggerCode logins (a subscription profile or pool, or an
  API-key profile), never on the CLI's own login in `~/.claude` / `~/.codex`, or it does not start and says why.
  The daemon's spawn path asks the broker for every session of the two, whoever starts it (app, command line, action,
  automation, reopening): the account a start names is taken while it is usable, and watched like any other. An existing session that ran on the machine login before and has no materialization
  identity gets a fresh one, recorded on it with the broker's account, at that launch; a session that has an identity
  but names no account gets the broker's account recorded by its runner as it attaches (the daemon hands it over in the
  child's environment; `mergeSessionMetadataForAttach`). A launch uses only its agent's own services
  (`agentConnectedServiceIds`): the broker, `resolveConnectedServiceAuthForSpawn` (before reading credentials or
  recording bindings) and an execution run's selection (explicit or per-service default,
  `prepareExecutionRunConnectedServices`) ignore a binding for another provider's service. `chooseLaunchSelection`
  answers a profile, `none` (no usable account, or the list could not be read) or `management_denied` (the
  `decideLaunch` refusal, decided once per launch), and the spawn fails with that reason; the daemon's log has it with
  the state of each account. An account is usable until its login needs a new sign-in
  (`isConnectedServiceCredentialHealthStatusUsable`). One whose last renewal or usage read failed
  (`refresh_failed_retryable`) is taken only when there is no other, and the start renews its login first whatever the
  token's expiry, which also tells whether the login is dead. Execution runs (auditors, delegated runs, and the one-shot memory-hint, replay-summary and project-map
  prompts of `runEphemeralExecutionRunTextPromptWithRunnerConfig`, of which the agent keeps no conversation) with no connected selection ask the same broker
  through `POST /terminal-account/launch` (`ensureConnectedLaunchBindings`) and fail closed when it refuses; an
  auditor that gets no account is reported unavailable. A resumed run goes through the same owner
  (`resolveExecutionRunResumeBackendOptions`): it gets the account it recorded or, if it recorded none (it started on
  the machine login before), the broker's choice, or it does not resume. A session typed in a terminal is started by the daemon
  like any other, so subscription logins work there too; `--auth` names an account (`--auth native` is refused). A
  child session (fork) of Codex or Claude always gets a fresh materialization
  identity, since the broker binds an account as it starts. `TerminalAccountAssignmentV1` reads the
  `mode: 'native'` older apps wrote as `auto`. The broker never switches, fails over or rolls back to the
  machine login; a session still running on it from before keeps running and is shown as such until it stops.
  A capability probe the daemon serves (models, commands and skills; for Codex also modes and options) that names no
  account of the agent's own services reads the account an automatic launch would run on: `previewLaunchSelection`,
  the broker's ranking from the quotas already known, which claims nothing and refreshes nothing
  (`setProcessLaunchAccountPreview`; a session process installs none, since its environment is its account). It asks
  only for methods whose adapter needs a login (`connectedServiceAuth`), and never when the environment of the
  request brings its own credential or endpoint (`environmentSelectsAuth`), so a subscription token is not sent to
  a custom gateway. When the broker refuses, the probe fails with the launch's reason, which the app shows above its
  built-in model list.
- **An account's login goes only to its own provider.** What the computer is set to never decides which login a session,
  a background run or a look-up uses, nor where that login goes: not the daemon's environment, not
  `~/.claude/settings.json`, not `~/.codex/config.toml`. One function per agent takes out of the environment what would,
  for every way its program is started: `isolateClaudeRuntimeAuthEnv` (the lists in `claudeAuthEnvKeys.ts`: any other
  login, among them a named profile and a federated identity; another address or cloud, and with it that provider's model
  names) and `isolateCodexRuntimeAuthEnv` (`CODEX_LOGIN_ENV_KEYS`). The copy of the settings that an account's folder gets
  is cleaned in the same way (`sanitizeClaudeAccountSettingsJson`, `dropCodexLoginRoutes`) each time the folder is
  prepared, also for a session that finds its conversation there already and for a folder with private settings. An
  Anthropic API key may go to another address, but only to one its start names (a profile or `--env`): an account that
  holds the key of a relay needs `ANTHROPIC_BASE_URL` there. Network proxies stay. Not covered: a role of the user's
  own (`~/.codex/agents/*.toml`) that names another provider; and, for an account of Anthropic, an address in the
  settings of a folder the user has trusted, which Claude Code uses there as it does without PiggerCode. A
  [third-party account](claude-feature-matrix.md#third-party-accounts) goes nowhere else in such a folder either.
- **What an account's folder keeps.** Its settings come from the user's own folder at every start, so what is changed in
  Claude's settings inside a session is gone at the next one; a folder PiggerCode manages is never the source. An API-key
  account of either agent has a folder like a subscription: Codex finds the key in its `auth.json`; Claude's `.claude.json`
  keeps folder trust, allowed tools and history, loses only the fields of a sign-in (`oauthAccount`, `primaryApiKey`), and
  is written so that Claude asks neither about the key nor through its first-run pages. Removing an account leaves its
  folder on the computer.
- **Native token ownership (Codex).** A Codex CLI with an account home refreshes its login itself.
  While such a client runs (any live runtime target, including one reattached after a daemon
  restart), or a launch holds the login (`holdNativeCredentialLaunch`, from before the preflight until
  the session's or run's runtime target registers; a switch holds its target login while it reads it
  and writes its home), every refresh entry reads the client's rotation
  back instead of rotating: compare-and-set against the relay revision the home was projected from
  (`readCodexAuthStoreRotation`). A hold waits for a rotation in flight to be persisted
  (`credentialReady`, not its distribution, which may itself restart a session into that login), and
  a held launch materializes the refresh owner's current record, so a rotation that finished while the
  hold waited is never replaced by the spent one read before. Before a rotation is uploaded, the home's
  projection marker records the relay credential the upload is compared against as confirmed and the
  rotation among `uploading` (every upload against that base that has not resolved: an answer can be
  lost, a write can land after it timed out); a read-back that finds the relay on one of them treats it
  as the base and uploads a later rotation on top of it instead of discarding it as superseded.
  Rotations are read back on refresh ticks, when any runtime target leaves the registry (a session's
  client exits, a run is released), and on a usage 401, after which the request is retried once
  with the read-back login; a second refusal marks usage stale while a client holds the login, never
  reconnect-required. A rotation that cannot be read back (its upload fails), or a home that cannot be
  read or updated, holds the login the same way: the daemon does not rotate the possibly spent token,
  and a refused usage request only marks usage stale. The Codex home writer never overwrites an
  unsynced rotation; a relay echo of a read-back neither rewrites the home nor restarts the client,
  and its revision is recorded as applied for those clients (no switch to the same account).
  Account-login Codex terminals run embedded (`-c cli_auth_credentials_store="file"`): codex 0.171's
  default background server lives in the account home and outlives the terminal.
- **Compare-and-set required.** A relay without credential revisions cannot take a read-back, so
  subscription-login launches are refused there.
- **Deleting a login** reads the managing machine from the server's settings (one strict read) and asks
  it (`daemon.connectedServices.loginUse`); it is refused while any session or run uses the login
  (whoever refreshes its tokens), a rotation is in flight, one is not read back or a home cannot be
  inspected, when no machine manages subscription logins, and when the settings or the managing
  machine cannot confirm. A launch starting between that answer and the delete is not prevented (it
  keeps running on its own home's tokens).

Not yet: pools of logins whose client rotates its
own token (Codex) are refused at launch and at a switch (`shared_pool_home`): their members would share one group
home, where switching could overwrite a member's unsaved rotation, a reattached session could not
tell which member it holds, and a read-back would look like a switch. Pools open again once pool
sessions use per-account homes.
Downgrading any machine requires pausing pools, draining managed sessions and deleting the
subscription logins first; a machine downgraded while offline without that is not detected.

Execution-run isolation no longer assigns private XDG cache, data or state
directories. User-configured locations and ordinary tool caches are preserved,
while inherited connected-service authentication is still scrubbed. Account
selection, pool cutover, refresh and recovery remain with their existing owners.

## API client architecture

```mermaid
graph TB
    subgraph "API Clients"
        Base[ApiClient]
        Session[ApiSessionClient]
        Machine[ApiMachineClient]
        Encrypt[encryption.ts]
    end

    subgraph "Server"
        HTTP[HTTP API]
        Socket[Socket.IO]
    end

    Base --> |POST /v1/sessions| HTTP
    Base --> |POST /v1/machines| HTTP

    Session --> |session-scoped| Socket
    Machine --> |machine-scoped| Socket

    Encrypt --> Base & Session & Machine
```

### HTTP
`ApiClient` (`src/api/api.ts`) handles:
- Session creation (`POST /v1/sessions`) with encrypted metadata/state.
- Machine registration (`POST /v1/machines`) with encrypted metadata/daemon state.
- Other CRUD actions through `ApiSessionClient` and `ApiMachineClient`.

### WebSocket

```mermaid
graph LR
    subgraph "ApiSessionClient"
        S_In[Receive: update]
        S_Out[Emit: message, update-metadata,<br/>update-state, session-alive]
    end

    subgraph "ApiMachineClient"
        M_In[Receive: machine updates]
        M_Out[Emit: machine-alive,<br/>update metadata/state]
    end

    Server((Socket.IO)) --> S_In & M_In
    S_Out & M_Out --> Server
```

`ApiSessionClient` (`src/api/session/sessionClient.ts`) connects to Socket.IO as a **session-scoped** client:
- Receives `update` events and decrypts message content.
- Emits `message`, `update-metadata`, `update-state` and `session-alive`.

`ApiMachineClient` (`src/api/apiMachine.ts`) connects as a **machine-scoped** client:
- Sends `machine-alive` heartbeats.
- Updates machine metadata/daemon state with optimistic concurrency.
- Receives machine updates and merges them locally.

### Encryption

```mermaid
flowchart LR
    subgraph "Client-side"
        Plain[Plaintext Data]
        Encrypt[encryption.ts]
        B64[Base64 Encoded]
    end

    Plain --> |encrypt| Encrypt --> B64 --> |send| Server[(Server)]
    Server --> |receive| B64 --> |decrypt| Encrypt --> Plain

    style Plain fill:#e8f5e9
    style B64 fill:#fff3e0
```

The CLI encrypts client content before it leaves the machine using `src/api/encryption.ts`.
- Session metadata, agent state, messages, machine state, artifacts, and KV values are encrypted client-side.
- On-wire encoding is base64; see `encryption.md`.

## Terminal hosting (development)

Every session is its agent's own CLI in a tmux window that the daemon opens, whoever asks for it: the app, the command line,
an agent's action, an automation, a reopening. PiggerCode owns the session's identity, the choices its agent starts with, its
account and its recovery; tmux owns the terminal process and the screen. `terminal/attachment` records which window belongs to
which session, and attach, stop and supervision go by that record.

`resolveTmuxPlacement` (`terminal/runtime/terminalConfig.ts`) says where the window opens: on PiggerCode's own tmux server,
unless the start names another tmux session or socket root. A start that asks for another kind of host (older clients could)
gets the default place. Without tmux on the machine, or with a socket root in a shared folder whose computer is away, the
start fails and says so.
The daemon creates a missing socket root before contacting tmux; passing the root only into the window's environment would
create the window on the ambient server while recording a different attachment endpoint. On macOS, PiggerCode's own server has
a private socket root under `/tmp`, scoped to the PiggerCode installation and its executable path
(`piggercode-tmux-<uid>-<scope>`) and verified as owner-only (`0700`) before contacting tmux. An update can change the path
macOS uses for protected-folder grants while the previous tmux server is still running: new windows use the current
executable's socket, and existing attachments continue to use their recorded sockets.
Every tmux target the CLI builds for a window (liveness probes, input capture, kill-window, attach plans, the daemon's
unbound-host disposal) carries the exact `=session:` prefix, because window ids (`@N`) are reused after a tmux server restart.
Liveness first resolves the target with `has-session`; a successful `display-message` for a missing window is not ownership
proof.
Detached tmux creation uses the configured session `default-size` when no client is attached to that session. The shared tmux
command owner reconciles the exact created window instead of inheriting dimensions from clients of unrelated sessions under
tmux's `latest` sizing policy. It preserves inherited or explicit window sizing policy so attaching a client still controls
its geometry. An unsuccessful geometry reconciliation is logged and does not retry a successful creation.

That a window was asked for and that the session is ready are separate facts. When tmux does not confirm whether the window
opened, the start fails with the advice to look at tmux before trying again, and keeps its private launch inputs, because a
runner may still read them. They are removed when the window provably did not open or the runner has exited; missing files are
idempotent, while other cleanup failures are recorded in the default file log.
The webhook waiter is armed before asynchronous accepted-marker persistence; host binding completes only after that
persistence succeeds, and a window that cannot be bound to its session is closed again. An accepted runner can already have a
known session ID without being ready: nonce readiness remains pending until the common finalization owner settles success or
failure. Recovered requests with no active startup finalizer recheck the accepted runner marker, any required exact terminal
attachment, and session RPC serviceability through their existing owners. Those checks revalidate current custody after
asynchronous reads; a known session ID alone cannot admit a recovered launch. A pending lookup can reprove readiness
immediately after publication without extending its original retention deadline. Completed success or failure remains
authoritative.
All exit sources use the canonical child-exit owner: it preserves live-runner promotion, reports an actual early exit to the
existing waiter immediately, and waits for the existing startup finalization promise before retiring its artifacts. The
report-marker producer also joins pending writes to the correlated tracked session. Actual exit closes and drains that work
before marker retirement; wrapper promotion keeps the live runner's custody and transfers the existing waiter's PID key. These
associations are transient tracking state, not a persisted lifecycle or another registry. They prevent delayed writes from
recreating artifacts after exit cleanup. Nonce HTTP resolution consumes the same readiness owner; a seeded session ID alone is
never readiness evidence.

Daemon startup reattachment uses the same terminal serviceability publication owner as live session reports. This retains the
exact attachment identity and lifecycle before runner exit; exit retirement cannot clear a replacement attachment's
serviceability. When a runner exits, the disconnected-host supervisor looks at its window: a positively dead one retires its
exact attachment, and one that still lives, or that cannot be told, is left alone and keeps the session's exit marker. A
reopened Claude session first lets go of the window it ran in before (`releasePreviousClaudeTerminalHost`): a start is refused
while something may still run there, since two windows would write to one conversation.

Explicit Stop and normal exit share the same exact attachment-disposition owner. CLI Stop delegates acknowledgement expiry to
the relay's existing finite forwarding deadline instead of imposing a shorter generic machine-RPC timer. Local Stop requests
follow the daemon operation by default; explicit caller deadlines and cancellation remain available. A guarded refusal to
signal never authorizes an unsafe kill: Stop rechecks positive runner exit before deciding that termination is incomplete.
Transport timeout or disconnect still does not prove physical termination.
After proving runner exit, Stop supplies its captured attachment to that owner: if normal exit already removed the descriptor,
the same owned-host disposal and metadata-retirement pipeline still completes. The canonical descriptor reader distinguishes
absence from unreadable evidence; a replacement or unreadable descriptor never counts as successful completion.
After the old host is positively dead or its captured runner has exited, a newer remote serviceability projection does not
block retirement of the old local evidence. That projection remains untouched. Remote-only recovery without captured local
custody still refuses a changed target; transport failures remain retryable.

On Linux, new runners use a systemd user scope when the provisioned `happier-jobs.slice` policy is available
(`buildTmuxSpawnConfig`). Otherwise the runner launches directly and inherits the tmux server's cgroup. The scope sets
`OOMPolicy=continue`: when the kernel OOM-kills one process inside it, such as a tool command, only that process fails and the
runner and its agent keep running. With systemd's default `stop`, one such kill stopped the whole Session. The installed
daemon service uses `KillMode=process` so direct children can survive a daemon restart. Reattachment tracks existing sessions
in their current cgroups. The daemon strips the retired self-migration flag from child environments and masks it in tmux
windows so an older runner snapshot cannot reactivate cgroup writes.

Machine CLI authentication probes describe ambient credentials, not a session's selected connected-service credentials. The
shared UI local-control eligibility owner treats ambient logout as inconclusive when the session has a valid connected binding
for its catalog provider. It does not infer that those credentials are valid.

### Sessions an older version started

Up to CLI 0.3.83 the command line and older apps started a chat: PiggerCode ran the conversation itself, in the user's own
terminal, in a tmux, Zellij or Herdr window, in a Windows console, or without any. The daemon starts none any more, and the
code that ran them is gone, but a chat that was running when the CLI was updated keeps running on its own version. What stays
is what such a session needs until it ends:

- **Adopt, watch and stop.** Reattachment, the serviceability projection and Stop read the attachment records those versions
  wrote. A record of version 3 is `borrowed`: the agent ran in a terminal the user had opened, so stopping ends the runner,
  and the native client it recorded, without closing the user's pane. For Zellij and Herdr a host adapter
  (`integrations/{zellij,herdr}/adapter.ts`) can tell whether the pane lives and close it, nothing else.
- **Attach.** `piggercode attach` still joins every such host. A Codex chat that shares its app server with a native client
  (`provider_attach`) gets the client from the attach command itself (`backends/codex/attach`): the running session is asked
  over the encrypted session RPC first, and a refusal starts nothing. For a managed window the command asks the session's
  switch owner to restore it before joining; a rejected, malformed or failed answer does not count as attached.
  The client's launcher holds a private lifetime channel to the attach command: when that exits or dies, the launcher ends the
  client's process tree, and never the surrounding pane or an independent provider server.
- **Herdr after a restart.** The recorded public pane ID is only a restoration hint, since a restarted server gives its
  terminals new ids. Attach can start the recorded server (`restoreRecordedServer`, only in the exact namespace it recorded)
  and open that pane to run its saved resume command, which carries PiggerCode's context in a `--runtime-context` prefix
  (home, relay profile and endpoints, daemon scope; no credentials, and URLs with embedded user information are rejected).
  Opening the pane neither authenticates nor rebinds the session.
- **Reopen.** A chat that has stopped, or that the app moves with 「切换到终端」, opens as its agent's terminal on the same
  conversation. The window it ran in is let go of first (above).

These paths can go once no computer has such a chat running; the readers of what such chats stored stay as long as their
transcripts do.

## Daemon architecture

Startup reattachment and resume of an already-running session reconcile both
the daemon's session access key and the session's machine routing metadata.
The recovered-session machine-control owner uses the existing versioned
metadata update owner, and changes routing only while the recorded host PID
still matches the locally adopted runner. Matching workspace-location bindings
follow the daemon identity; provider session ids, paths and unrelated metadata
remain intact. The runner keeps its existing authenticated publisher connection.
This recovery does not retire or replace that publisher's old Machine identity;
replacement must wait until its surviving publishers have finished or migrated.
A handoff that has published another runner's PID is left untouched.

```mermaid
graph TB
    subgraph "Daemon Process"
        Control[Control Server<br/>127.0.0.1:port]
        Sessions[Session Map]
        MachineClient[ApiMachineClient]
    end

    subgraph "Child Processes"
        S1[Session 1]
        S2[Session 2]
        S3[Session N]
    end

    CLI[CLI] --> |IPC| Control
    Control --> Sessions
    Sessions --> S1 & S2 & S3

    MachineClient --> |heartbeat| Server[(Server)]
    MachineClient --> |state sync| Server
```

The daemon is a long-lived process responsible for running sessions in the background and maintaining machine presence.

### Lifecycle

```mermaid
flowchart TD
    Start([startDaemon]) --> Validate[Validate version]
    Validate --> Lock[Acquire lock file]
    Lock --> Auth[Authenticate]
    Auth --> Register[Register machine with server]
    Register --> Control[Start control server]
    Control --> Track[Track child sessions]
    Track --> Sync[Sync daemon state to server]
    Sync --> Running([Running])

    Running --> |SIGTERM| Shutdown[Cleanup & exit]
```

1. `startDaemon()` validates the running version and acquires a lock file.
2. It authenticates and registers the machine with the server. `relayConnection.ts` keeps whether the service is
   connected and why the last attempt failed. The control server's `/ping` answers it, and `piggercode setup` and
   `piggercode status` go by that answer: a shell can have other proxies and certificates than the service.
3. It starts a local **control server** for IPC.
4. It keeps a map of tracked child sessions and updates daemon state on the server.

In current development source, primary CLI runners own Session locks through a lexical scope in
`sessionRunnerLock.ts`. Fresh startup claims the resolved Session id before
constructing its realtime client; existing startup claims before attaching. Daemon presence and resume preflight already
read that same lock, so a runner waiting to publish its first webhook prevents
another activation from allocating a terminal host. Startup failure and normal
runner exit release the scope's locks; process-exit cleanup uses the same owner.

Before the child receives the created Session id, its server row can already trigger
Pending activation. Development source closes that remaining pre-lock window in
`resolveAcceptedExistingSessionStartup`: it reads the existing attach metadata only
when fresh daemon children await a webhook, and uses the webhook owner's shared
PID and wrapper correlation. `createSessionMetadata` publishes the
optional `hostProcessInstanceFingerprint` beside `hostPid`; the daemon verifies
that runner generation, machine and home before learning the tracked Session id.
It then rejoins accepted startup rather than launching another child. Learning
identity does not complete the webhook waiter, promote markers or claim readiness.
Process uncertainty and Stop still use the normal presence/resume fencing owner.
A correlated pending child with legacy or unreadable generation evidence is
explicitly fenced until startup completes; a positively different generation is
not associated. This adds no new lock, timer or cross-process registry.
The heartbeat delegates inferred process absence to `createOnChildExited`: a start that is
still under way stays tracked until its runner is proven gone. Explicit runner exit,
cancellation and the existing startup timeout retain their finalization ownership.
Wrapper promotion with a recorded generation uses the same presence classifier,
so a reused runner PID cannot be promoted into session custody.

In current development, `createOnChildExited` releases session-marker evidence only
through the tracked exit lifecycle. An exit notification for an untracked PID does
not authorize marker deletion. Failed terminal-exit staging retains tracking and
marker evidence. An exit during startup is told to the waiting start at once; the
tracked exit owner completes retirement after that start's finalization.

In current development, routine `writeSessionMarker` refreshes preserve the existing
marker's `activeTurnId` for the same Session under the marker mutation lock.
`updateSessionMarkerActiveTurn` owns lifecycle changes to that field. A delayed
metadata webhook therefore cannot resurrect a completed turn or erase an active
one before daemon reattachment; the webhook does not copy volatile turn state.
The marker format and restart-admission rules are unchanged.

Development startup recovery uses `daemonProcessScopeIdentity.ts` to keep runners
within their owning PiggerCode home and daemon lifecycle. Markerless recovery requires
recorded home and lifecycle identity; older runners without an explicit lifecycle
identity require the recorded active-server identity and a matching server URL.
An explicit lifecycle identity survives endpoint changes. Existing local markers
can supply ownership evidence when process inventory is incomplete, but cannot
override recorded foreign-home or foreign-scope facts. The child-environment
builder publishes the resolved home even when the daemon inherited no home override.

`piggercode doctor clean` ends whatever PiggerCode runs on the computer, for leftovers no other command finds: the service
and every session it started. Only the list of running programs leads to them, so `findServiceAndSessionProcesses` in
`daemon/doctor.ts` takes a program only when it is certain that it executes an entry of PiggerCode: other projects have a
`dist/index.mjs` too, so the folder around the file decides, and an editor or a search only names it. What stays uncertain
is left alone. The command shows the processes and asks first (`--yes` skips the question; without a terminal it refuses).
`endProcesses` signals a pid only while it still belongs to the process that was found, by its process-instance
fingerprint, and waits as long as stopping a session may take before it kills. Nothing else in the CLI recommends the
command.

### Usage-limit reset continuation (development)

`RuntimeAuthRecoveryScheduler` owns a daemon-backed wait for the exact failed
turn. When a directly selected profile reaches its reported reset time, recovery
admits a continuation through the existing dispatcher and Pending queue instead
of reclassifying the old failure or merely restarting an idle runner. Native
quota probes use the same continuation owner when they confirm readiness.
Admission and provider acceptance are not recovery proof; the existing outcome
proof must observe successful execution under the selected credential.

Active Session RPC checks and CLI/MCP checks route
daemon-owned attempts to that same scheduler. Provider-local checks remain for
attempts without daemon ownership; account-switch and reset-credit controls keep
their existing owners. A failed daemon check does not fall back to a competing
provider-local scheduler. Explicit user input is admitted through Pending rather
than waking an automatic continuation during pre-admission revalidation; the
existing dispatcher suppresses obsolete continuation when newer input is queued.
Cancellation, newer user input, and disabled automatic
resume take precedence, and the original interrupted input is never replayed.

Protocol's `buildUsageLimitIssueFingerprint` owns usage-limit issue identity for
the CLI and UI. Runtime-auth reporting captures that identity from the actual
failed issue and projects it separately from `runtimeAuthRecoveryAttemptId`.
Presentation uses recovery timing, cancellation, and action identity only when
its fingerprint matches the current issue. Older opaque attempt fingerprints
remain readable, but cannot establish that association; the UI shows the current
issue's supported recovery actions without attaching historical wait state.

### Model-capacity recovery (development)

`TemporaryThrottleRecoveryScheduler` owns scheduling after a terminal capacity failure.
The Codex adapter reports that terminal failure to host recovery without an extra
immediate retry; native Codex retry-in-progress notifications remain nonterminal.
Consecutive capacity failures wait 5, 10, 20, 40, 80, 160, then 300 seconds before
jitter of ±20%. Provider retry/reset timing is a minimum, not a replacement for
the backoff. The delay is capped, not the number of attempts.

The capacity streak survives continuation handoff. Pending acceptance, a new turn
id, or reconnection is not evidence of model recovery. Only an accepted completed
turn resets the streak. A handed-off continuation has no second retry timer while
its outcome is pending; user cancellation remains authoritative. Authentication,
quota, and non-capacity transport recovery retain their own classifications and
policies.

In current development source, reconnect readiness uses a fresh authenticated
feature observation and inherits that request owner's attempt deadline. A separate
health endpoint is not an admission prerequisite. Authentication rejection fails
closed; server failures remain retryable under the existing connection supervisor.
The deadline covers response-body consumption as well as HTTP headers, so a partial
feature response cannot park reconnect probing indefinitely.
Diagnostic artifact collection likewise retains its existing request deadline until
the server response body has been consumed.

### Control server (local IPC)

```mermaid
sequenceDiagram
    participant CLI
    participant State as daemon.state.json
    participant Control as Control Server
    participant Daemon

    CLI->>State: Read port
    State-->>CLI: port: 12345

    CLI->>Control: GET /list
    Control-->>CLI: [sessions...]

    CLI->>Control: POST /spawn-session
    Control->>Daemon: Open the session's window
    Daemon-->>Control: Runner accepted
    Control-->>CLI: Accepted (spawnNonce)
    CLI->>Control: POST /spawn-session/resolve
    Control-->>CLI: Session started, or why not

    CLI->>Control: POST /stop
    Control->>Daemon: Shutdown
```

`startDaemonControlServer()` (`src/daemon/controlServer.ts`) runs an HTTP server on `127.0.0.1` and exposes:
- `/list` (list active sessions)
- `/stop-session`
- `/spawn-session`, which answers as soon as the runner is accepted, and `/spawn-session/resolve`, which says how that start ended
- `/stop` (shutdown daemon)
- `/session-started` (session self-report) and `/session-start-failed`: a session's process that cannot come up says why, and the start ends with those words instead of waiting for the exit to be noticed

The CLI talks to this server via `controlClient.ts`, using a port stored in `daemon.state.json`.

### Session spawning

```mermaid
flowchart LR
    subgraph "Who asks"
        CLI[Command line]
        App["App<br/><i>machine RPC</i>"]
        Action[Agent action or automation]
    end

    Daemon["Daemon<br/><i>spawnSession</i>"]

    subgraph "tmux window"
        Runner[Runner] --> AgentCli["The agent's own CLI"]
    end

    CLI --> |/spawn-session| Daemon
    App --> |spawn-session| Daemon
    Action --> Daemon
    Daemon --> Runner
```

Every start and reopening goes through the daemon's `spawnSession`: from the command line over the control server, from the app
and from other machines over the machine RPC, from an agent's action or an automation inside the daemon. It answers as soon as
the runner in the window is accepted; how the start ended is asked with the start's `spawnNonce` (`/spawn-session/resolve`,
`daemon.spawnSession.resolve`), and `settleSpawnSessionNonce` (`packages/protocol/src/spawnSessionNonce.ts`) is the one loop
every client waits with.

The runner registers the session's own RPC handlers (`registerSessionHandlers`: shell commands, file operations, search and
diff helpers).

**Terminal sessions (「终端」).** A session runs as its agent's own terminal app, not a chat: plain `claude`, `codex` or `agy`
in a tmux window. (Up to CLI 0.3.83 the daemon started a chat unless the request said `nativeTerminal`, so clients still say
it, on the machine RPC and to the runner as `--native-terminal`; it is accepted and ignored.) The runner
(`terminal/nativeTerminal/runNativeTerminal.ts`, with each provider's launch in `backends/<provider>/nativeTerminal/`) gives
whatever it adds as the CLI's own flags: Claude's renderer, the new-session screen's choices and the account's subagent limit
(below), the status line, and what audits and shared folders need. It takes the text
typed in the new-session screen (or given by `session create --prompt`, an agent's action or an automation) out of
`PIGGERCODE_DAEMON_PENDING_FIRST_INPUT` and passes it as the CLI's first prompt after `--` (a reopened Codex conversation gets it
another way, below); with nothing typed the CLI opens without one. `claude` gets
`--session-id <id>`, or `--resume <id>` once the conversation has a transcript; `codex` gets nothing, or `resume <thread id>`.
The transcript is looked for with the session's folder first and then with every other folder of the same config directory
(`backends/claude/utils/findClaudeTranscript.ts`, also behind the daemon's check before a start and behind account
switches), because that is where Claude itself looks: it moves the transcript when the conversation goes to work in a
worktree, and a conversation opened from another folder stays with that folder (Claude Code 2.1.358). Up to CLI 0.3.87 only
the session's folder counted, and such a conversation opened blank.
Since CLI 0.3.30 `codex` also always gets `--no-alt-screen` (new and reopened): the conversation is written into the
terminal instead of codex 0.167's own alternate screen, so it is the tmux pane's history, scrolled and selected like
Claude's; `resume` replays it there and a resize rewrites it at the new width. (It came with a Codex terminal that showed
only its header; that was the view's Ctrl+L, below, which CLI 0.3.31 no longer sends.)
Since CLI 0.3.26 `claude` also gets its renderer as a `--settings` flag: a running `claude` switches renderer when `tui`
changes in a settings file, and a session switched out of the fullscreen renderer that way stays blank or cut off until
`claude` restarts; a flag outranks the settings files. CLI 0.3.26–0.3.34 passed `{"tui":"default"}`; since CLI 0.3.35 it
is `{"tui":"fullscreen"}`: the window takes the size of the device in use (below), and the fullscreen renderer draws its
screen anew at every size, while the default one reflowed what it had printed into broken, repeated lines.
Since CLI 0.3.24 both also get the new-session screen's choices, which the runner reads from its session-control flags
(`--model`, `--permission-mode`, `--agent-mode`) and from the session's config-option overrides
(`NativeTerminalControls`): `claude --model <id> --permission-mode <mode>`, the mode from
`resolveClaudeSdkPermissionModeFromEnhancedMode` (plan mode is Claude's `plan`; 「默认」 passes none); since CLI 0.3.28 also
the chosen thinking level as `--effort <level>` (`resolveClaudeEffectiveEffortForModel`: only with a chosen model that has
that level, and also when it is the model's usual one, because claude would otherwise use the `effortLevel` of its own
settings files) and Ultracode as `"ultracode": true` in the one `--settings` flag (since CLI 0.3.71 an explicit off as
`"ultracode": false`, and the chosen level goes with it: Ultracode keeps the level, see `docs/agents-catalog.md`);
since CLI 0.3.37 a resumed Claude conversation without a chosen model or level goes on with the model and level of
its last reply (`readClaudeLastReplyChoices`: the newest reply in the transcript that is not a subagent's or a `<synthetic>`
notice, its `requestedModel`/`message.model` and `effort`), because claude's own `--resume` keeps neither and the app's
「重新打开」 sends none; a level goes only with the model it was used with, and an unreadable transcript leaves both to
claude's settings files (logged), and
`codex --model <id>` with `resolveCodexCliPermissionArgs` (`--ask-for-approval`/`--sandbox`; 「CLI 设置」 passes none so
config.toml decides; codex 0.167 takes only `on-request` or `never`), thinking as `-c model_reasoning_effort="…"` and Fast as
`-c service_tier="fast"`. Codex takes `-c` only without its shared background server (it says so in a startup line), and since
CLI 0.3.81 every Codex terminal gets one for its window title (below), so all of them run embedded. Since app
0.3.33 the new-session screen offers no agent mode and sends none (a terminal switches its own: Claude with Shift+Tab;
`--agent-mode` stays for older apps); it takes no review comments and no files other than images,
and its `@` offers files only (`/` the CLI's commands). Since app 0.3.34 images pasted or dropped there are put on the
session's computer when it is sent, where a terminal's pasted image goes (the attachment settings; `useNewSessionSend`,
machine-scoped `sessionAttachmentsUploadFile` through the shared transfer policy, the folder made absolute with that
computer's home), and their absolute paths end the first prompt, one per line: Claude and Codex read an image from its
path. They stay in the screen until it closes on a started session, so another try reuses the uploads. Codex
cannot be told a new thread's id, and no file says which thread is this terminal's, so since CLI 0.3.81 the runner has
Codex show the id in its window title (`-c tui.terminal_title=["activity","thread-id","thread-title","project-name"]`, for
this session only and over the user's own choice; `codexTerminalFollower.ts`): it reads its tmux pane title every 0.5 s until
Codex is on its main screen and every 3 s from then on, finds the thread whose id starts with what the title shows (Codex cuts
the id after 29 of its 36 characters; codex 0.180.0) and records it as `codexSessionId`, following `/new`, `/resume` and forks.
That title is also the only sign of the main screen: Codex draws one that looks the same, input box included, while it still
reads its login or may ask something, and sets its title only after that. A subagent looked at in the terminal does not count,
and while the title shows a thread that has no file yet, the conversation is unknown, so nothing goes on with the last one.
(Before, the title's *name* was looked up among the threads of the session's folder. A long name or folder name, which
Codex cuts, or a session in a subfolder of a repository never matched: no title, and a blank conversation on reopening.)
Claude keeps a record of what each of its processes shows, `<config dir>/sessions/<pid>.json`, which the runner reads every
second (`claudeSessionStatusFollower.ts`). Besides what Claude does it names the conversation and the folder Claude works in;
`/clear` and `/resume` change the first, a worktree the second. `claudeConversationFollower.ts` records the conversation as
`claudeSessionId` and reads the title from its transcript, wherever that lies now. A write the relay rejects is tried again
at the next look and, when the CLI ends, up to twice more; what Claude no longer shows is not written. Only a conversation
changed in the last second before the CLI ends is missed. (Up to CLI 0.3.87 the id was written at the start only: reopening
the session, or moving it to another account, went back to the conversation from before `/clear`.)
Claude keeps a conversation in a file only from its first message on. So after a `/clear` there may be none, and the session
is opened with a new conversation; one that had begun and whose file is gone is refused, so that nobody gets an empty one
in its place (`hasClaudeConversationBegun.ts`). It has begun when its file is in the user's or the account's folder, or when
it has a title. The title in the metadata stays after a switch until the new conversation has one; whose it is,
`providerSessionInfoV1.sessionId` says.
Titles come from the CLI: Claude's own title in the transcript (`readClaudeTitleRecord`), Codex's name of the thread in
`session_index.jsonl`, through `applyProviderSessionInfoUpdate` with the `follow` title policy (the session title follows the
CLI's until the session is renamed). Codex names a thread in a helper that reads config.toml without the command line's
`-c`, and fails on an MCP server it knows from there only: each server a terminal session adds that way (the audit's and an
account login's status panel) therefore also stands in config.toml, switched off, which the session's `-c` turns on
(`codexSessionMcpServers.ts`; the user's own file is only ever added to).
Codex asks once whether to trust a folder and keeps the answer in its home's config.toml. An account's home gets that file
anew from the user's own at every start, so an answer given in a session is added to the user's own once Codex shows its
main screen (`codexFolderTrust.ts`): only one about the session's folder or its repository, never over a decision that is
there, and not where the account's config is not made from the user's.
The account's subagent limit (`sessionSubagentLimit`; terminals obey it in versions after CLI 0.3.87, before that only chats
did) is a number in the `env` of Claude's one `--settings` flag (`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`) and
`-c agents.max_concurrent_threads_per_session=<n>` for Codex. 0 turns subagents off: Claude ignores a 0 there, so it gets
`permissions.deny: ["Agent"]` and `disableWorkflows` (neither when Ultracode was chosen for the session), and Codex
`-c agents.enabled=false -c features.multi_agent_v2=false`, because the first alone leaves the tools of its newer way. Claude
does not count Ultracode sessions and workflow agents, and a limit that the user's own `config.toml` gives `multi_agent_v2`
stays above the account's (Claude Code 2.1.358, codex 0.180.0). It is read for every CLI the runner starts: before a start
or reopening the service looks for newer account settings (`accountSettingsVersionHint`, from the app and from the command
line, which sends 0 when it has read none), and a CLI replaced for another account waits for a change the session was
told of (`ApiSessionClient.whenAccountSettingsSynced`).
What a reopened Codex conversation is to go on with is not given to `codex resume` but entered into the terminal once the
main screen is there with an empty input box: codex 0.180.0 now and then keeps a prompt from its command line back and sends
it at some later time (it hears about its login while it reads the account's usage, which it does first in a conversation
that once hit the limit, so mostly right after a move to another account). The box is empty while it shows Codex's own words,
which Codex draws dim and only as long as nothing is typed (`readCodexInputBox`); the frame and colours say nothing: they go
by the terminal's, and tmux 3.6 and later promise 24-bit ones to every program. With a user who is quicker, the account switch's
"continue" is left out and the text from the new-session screen waits for the input box. When tmux took nothing of it, the
next look tries again; when some of it may be in the terminal, it is left there for the user. Whatever a runner enters
into its CLI (`OwnTerminalPane.typeLine`) is a paste followed by Enter: Codex takes an Enter right after quickly typed text
for a line break in it and sends nothing.
The runner stops the CLI when the app stops the
session and ends the session when the CLI exits, keeping a failed exit on screen until Enter. A chat of an older version
becomes a terminal when it is reopened: its chat runtime record (`agentRuntimeDescriptorV1`) is dropped on attach so the
conversation the terminal writes is the one reopened. Since app 0.3.29 the app has no chat view. Its spawn and resume payload
builders (`sync/domains/session/{spawn/spawnSessionPayload,resume/resumeSessionPayload}.ts`) always send `nativeTerminal`, and
the app (`machineSpawnNewSession` / `resumeSession`) and the command line refuse a machine whose daemon does not publish
`daemonNativeTerminalSessionsSupported` ("Update the PiggerCode CLI on this machine…"), since that daemon would start a chat.
**Antigravity terminals.** Google's Antigravity CLI (`agy`, agent id `agy`) has terminal sessions. Without a terminal it is
used only for [runs that only look](#runs-that-only-look) (model reviews, the first map of a project); it takes no other
delegated work. The runner (`backends/agy/nativeTerminal/agyNativeTerminal.ts`) starts `agy` with `--model=<id>` when one was chosen, the permission choice as agy's execution mode (「默认」 passes none, so the user's own
`agentMode` decides; read-only `--mode=plan`; safe-yolo `--mode=auto`, which agy turns into its default mode where `auto`
is unavailable; yolo `--dangerously-skip-permissions`), `--conversation=<id>` to reopen, and the typed text as
`--prompt-interactive=<text>`, also on a reopened conversation (the `=` keeps text that starts with a dash a value; agy
1.5.14 takes the two together, and for a conversation it cannot find it warns and starts a new one with the prompt).
agy cannot be told a conversation id either, but it runs a `title` command with its state as JSON on stdin whenever that
state changes (the status line payload of https://antigravity.google/docs/cli/statusline.md, agy 1.5.14). The runner adds
one with `--settings=` (alongside `altScreenMode: "always"` so agy draws on the alternate screen like Claude Code's
fullscreen TUI instead of rewrapping inline output across device sizes or holding the pane in tmux `copy-mode`; this
session only, layered over the user's own settings and never saved, checked on agy 1.5.14 and 1.5.20):
it writes the state whole into the session's file (`PIGGERCODE_AGY_STATE_FILE`, in a private folder made right before
agy starts and removed when the session ends) and prints nothing, so the window title stays. Read once a second, the
file gives `conversation_id` (`agySessionId`; agy opens a conversation as it starts, before any prompt, so the id is
empty only while it signs in, and `/clear` or `/resume` inside the terminal shows another id at once) and what agy
shows: `working` or `tool_use` is a turn, `tool_confirmation_pending` an approval it waits for, `idle` (with
`task_count` for background work) its input box, and any other state (`authenticating`, `initializing`, and
`reviewing`, whose meaning agy does not document) is unknown. The session title (`follow` policy) comes from agy's
conversation index, `~/.gemini/antigravity-cli/conversation_summaries.db` (read-only through
`utils/sqlite/sqliteSync.ts`, at every read): agy names a conversation there some seconds after its first turn, with no
state change to tell, and the state's `conversation_title` carries only a title the user set with `/rename` (which also
lands in the index); that one is used when the index cannot be read. All of this was observed on agy 1.5.14 with a Google
AI Pro account (2026-11-22). Session writes run beside the reads, one at a time, so a slow relay never holds up
what agy shows, and stopping reads the file once more, so a switch in agy's last second is still recorded. The command
is `sh`, so this is macOS and Linux only, as tmux is. Sign-in, models and settings stay agy's own: the first `agy` in a
session's terminal signs in (no login status is probed: agy keeps its sign-in in a file only where there is no keyring),
and agy updates itself, so the app offers no CLI update for it.
The session view (`components/sessions/nativeTerminal/NativeTerminalSessionContent.tsx`) attaches to a running
terminal, reopens a stopped session as its terminal (resuming the same conversation, an older chat's too), and
offers 「切换到终端」 on a chat that still runs (stop, wait until it ended, reopen). A daemon from CLI 0.3.16–0.3.17
starts Claude terminals only and refuses Codex ones ("codex has no terminal sessions").
The app's view of a terminal is one `piggercode attach` (`terminal/attachment/tmuxAttach.ts`, planned in
`tmuxSingleWindowAttachPlan.ts`, running `tmux -u` like `TmuxUtilities.clientArgs` so UTF-8 box-drawing and CJK stay intact
even when the daemon started without a UTF-8 locale): a temporary tmux session holding just the agent's window, with no status line,
destroyed with its client. The daemon runs it in a PTY (`daemon.terminal.*`, `api/machine/rpcHandlers.terminal.ts`) keyed
by the session and, since CLI 0.3.35 and app 0.3.40, by the app install asking (`viewerId` in the `session_attach`
launch, from `getAppInstallId`): each device is then its own tmux client, and tmux (`window-size latest`) gives the
window the size of the device that attached, redrew, typed or clicked last, drawing it correctly on the others; a view
larger than the window shows blank space around it (`fill-character ' '` on the agent's window, CLI 0.3.36; tmux's
default is rows of `·`). Since app 0.3.97 a view whose size changed while its attach was on the way sends the new one as
soon as it is attached (before, the client kept the first: the icons beside the terminal come a moment after it, so a
session opened for the first time was drawn about five columns too wide). What is typed while the attach is on the way
waits in the daemon and is handed over in one piece once the attach draws (`readsOnceItDraws` in
`daemon/terminalPty/terminalPtySessionManager.ts`; versions after CLI 0.3.87). Before, it went to the PTY, which still
treats keys as a plain terminal does: Enter arrived as a line feed, for the agents a new line instead of "send", and
Ctrl+C ended the attach. Since app 0.3.41 a view also takes the window
back when it comes into use without input: when
it starts reading an attach that already ran, when its app comes to the front or its window gets focus
(`subscribeToRuntimeActiveChange` with window focus), and when its screen is shown again over another one (the
session view's `surfaceFocused`; on a phone also the session route's own focus, read by `SessionCockpitShell` outside
the cockpit's tab navigator, because the session's info covers the whole cockpit while its tab stays focused), it
sends the repaint below, which makes its client the latest. A covered view never takes the window. Before, every
device read one shared PTY, and each one's size change (or reconnect) resized it under the others; an app without a
viewer id, or an older CLI, still shares one. A view that lacks the start of an attach's output (a reopened view, whose
kept output is only the last 64,000 characters; one that fell behind the daemon's buffer, a `gap`; a second pane of
the same terminal) has the screen drawn again in place (`daemon.terminal.repaint`, `useMachineTerminalSession`): the
daemon sends the window-change signal to the attach's process group as a real resize would (a same-size resize sends
none; where a helper process owns the terminal, that one sends it), tmux redraws the whole window and sends its terminal modes again (mouse, bracketed paste, cursor; not the
alternate screen, which a fresh view does without), and the reading view clears and reads on from the cursor the daemon
answers (a second pane clears nothing: the redraw reaches it through the kept output). A redraw that does not get through
(no answer in time, or the connection dropped) says nothing about the machine: the view connects again and asks for it
again, as after any other lost connection (since app 0.3.86; a second pane instead keeps its screen as it is).
Only tmux-hosted sessions on macOS and Linux (the session's attachment record says tmux); other hosts, Windows and
older CLIs answer `terminal_repaint_unsupported` or do not know the call, and the view attaches afresh as before (a new
`piggercode attach`, about a second of CLI start-up). Since CLI 0.3.31 it types nothing into a session its metadata marks a 「终端」 (`nativeTerminal`;
`shouldRefreshRemoteControlOnAttach`):
the Ctrl+L that repaints a daemon chat runner's remote-control banner made Codex 0.167 clear its screen and drop the
conversation shown, each time the app opened a Codex terminal. Since CLI 0.3.23 it first sets two options on the agent's window: `allow-passthrough on`,
because Claude Code and Codex send each copy as an OSC 52 wrapped in tmux passthrough (their `tmux load-buffer -w`
path does not always find the app's client), and a `pane-mode-changed` hook that leaves tmux's scroll-back (copy)
mode at once when the pane has no history and no selection of its own: one wheel turn or drag before the CLI takes
the mouse would otherwise freeze the view on its blank first screen and swallow typing. Since CLI 0.3.28 the view's
temporary session has tmux's `mouse` on (whatever the machine's tmux config says), and the scroll-back moves one line
per wheel turn instead of tmux's five (`bind-key` in the `copy-mode` and `copy-mode-vi` tables of PiggerCode's own tmux
server): the app reports one turn per line the wheel or trackpad moved (`components/terminal/xterm/wheelTurns.ts`;
xterm.js 5.5 reports one per wheel event, however far it scrolled, so a trackpad's many small events scrolled several
times too far), scaled by the per-device 外观 › 终端 › 滚轮速度 setting (`terminalWheelSpeed`, half/equal/double). In the
phone app's terminal (a WebView page, `components/terminal/xterm/webview/xtermWebViewHtml.ts`) a one-finger swipe goes
through the same wheel turns while the program takes the mouse, one line per row the finger moved (xterm.js scrolls its
own lines on a swipe only when no program takes the mouse); a tap, not a swipe, opens the keyboard. Since app 0.3.97 the
terminal is the session's whole page: what can be done with it (account, audit, refresh, 「清屏」) is in the one bar over
it (`components/sessions/actions/SessionHeaderActions.tsx`, to which `NativeTerminalSessionContent` hands the terminal's
own two actions through `sessionTerminalActions.tsx` while it is on the page), and the app on a phone or tablet, and a
phone's browser, have a row of keys under it (`components/terminal/embedded/EmbeddedTerminalQuickKeys.tsx`: Esc, Ctrl+C,
Ctrl+D, Enter, paste). That paste goes through xterm's own (`term.paste`), so a text of many lines arrives unchanged and as
one paste, and a clipboard that is refused or empty is said. The app's terminal
(`components/terminal/xterm/XtermTerminalView.web.tsx`) writes what a program copies (OSC 52, tmux's own mouse
selection included) to the clipboard of the computer the view is on, never answers a clipboard query, and keeps a
copy WebKit refused outside a key press for the next Cmd+C (Ctrl+Shift+C off a Mac), until the user copies a selection
of their own; plain Ctrl+C still goes to the program. A view given output from before it started showing the terminal
(on reopening; `useTerminalSurfaceState`) gets it without its copies or terminal capability/cursor/color queries, which
already happened. What is typed in a view goes to its attach one batch at a time, in order
(`useEmbeddedTerminalTransportHandlers`, one queue per attach for all its views). When the last view of an attach
leaves it (it shows another conversation, or closes), what was typed there and not yet sent is dropped, also when a
view is back on the same attach before it went out; what is typed after that goes there again (since app 0.3.87; app
0.3.84–0.3.86 sent nothing more to an attach that a view had once left, until the app was restarted). A keystroke
that went out but got no answer, or whose connection dropped once it was out, stops input to that attach until it is
replaced (the refresh button in the session's bar, or a docked pane's own): it may still arrive later, after newer ones. A new stream (a re-attach, or another
terminal in the same view) starts on a fully reset terminal (RIS through xterm's write queue, also in the native WebView),
so mouse and focus reporting left on by the previous attach do not type mouse moves into the next one before tmux runs
again; 「清屏」 in the session bar's menu, a docked pane's Clear button (and a `gap` redraw) closes any interrupted OSC/DCS escape or line-drawing charset while
erasing the screen and keeping the running program's modes. WebKit (the desktop app on
macOS, Safari) with a Chinese or Japanese input method inserts a shifted key's character (the "(" of Shift+9) before the
key's keydown, which xterm.js 5.5 drops and then types the key's own "9"; `webkitImeInput.ts` sends such an insertion and
cancels that keydown (xtermjs/xterm.js#5887, open). Both terminals count character widths with Unicode 11
(`@xterm/addon-unicode11`), as tmux and the CLIs do: with xterm's default Unicode 6 table an emoji such as ✅ took one
column where tmux 3.3a gives it two, shifting the rest of its line. Both draw with WebGL (`@xterm/addon-webgl`) and
fall back to xterm's DOM renderer when WebGL is missing or its context is lost; on an Android phone the DOM renderer let
rows run past their last column, which was then cut off. All views of a session show its one tmux window, whose size
follows the device in use (above). With Claude Code's default renderer a width change made tmux rewrap the old screen
and Claude Code (2.1.325) print its banner and input again below it without clearing the old copy (Ctrl+L redrew only
its input area); the fullscreen renderer (CLI 0.3.35) draws the whole screen at the new size instead.
A terminal takes no messages from PiggerCode: nothing reads the pending queue of such a session, so `piggercode session send` and the
agents' own send action refuse it and say how to open it.

**Terminal notifications (since CLI 0.3.27, app 0.3.32).** The runner reports what the CLI shows (working, waiting
at a prompt, idle) through one owner, `terminal/nativeTerminal/nativeTerminalActivityReporter.ts`; each provider's
`follow` only reads it. Claude Code keeps it in `<config dir>/sessions/<pid>.json` (`status` busy/idle/waiting and
`waitingFor`; "input needed" is a question, "dialog open" a dialog the user opened and ignored, any other wait an
approval; since 2.1.323 also `shell`, idle while a background shell Claude started still runs, read as idle with
background work), read once a second (`claudeSessionStatusFollower.ts`). When that shell ends, Claude passes through
`idle` for a moment on its way to the shell's result (0.08 s on 2.1.330), so an idle right after `shell` counts only if
the next read still shows it. Claude stays `busy` while a background agent of its
own works, so a turn that ends then is reported once Claude is idle; its away recaps leave the status alone (checked
on 2.1.322). Codex shows it in the same window title the runner
reads every 3 s: a braille spinner before the title while it works, `[ . ] Action Required` / `[ ! ] Action Required`
while a prompt waits (`readCodexWindowTitle`; the title cannot tell an approval from a question, so it counts as an
approval). The spinner also turns while Codex starts its MCP servers with nothing asked, so it opens a turn only once the
screen shows one (`isCodexTurnShown`). Before its main screen a CLI can ask something first, such as whether to trust the folder; Codex and agy say so
nowhere but on the screen, which their followers read until the main screen is there (`readCodexStartupPrompt`,
`hasAgyStartupQuestion`): that is a question too, but opens no turn. The reporter turns that into:
- a turn that ends (the CLI back at its input box with no background work left): the session's `ready` event plus the
  phone push (`sendReadyWithPushNotification`), like a chat turn. While background work the CLI started runs on
  (Claude's `shell`, agy's `task_count`), the turn stays open: the app keeps showing it as running and says «待查阅»
  only once all of it is done;
- a prompt: `agentState.terminalWaiting` `{ on: 'permission' | 'question', since }` plus a `terminal_waiting` push
  with no request id or kind, so the phone shows no Allow/Deny buttons (only the terminal can answer);
- a CLI that quits by itself with an error: its terminal keeps the last words on screen until Enter, and that wait is
  `terminalWaiting` `{ on: 'exited', exitCode, since }` plus a `session_ended` push. A clean quit (exit code 0) is the
  user's own doing and a stop from the app is the app's: neither tells anyone.
`terminalWaiting` is cleared when the prompt goes away and before the session ends; a write the relay did not take is
made again with the next report and at the end, and a new runner clears one a dead runner left.
`deriveActivitySummaryFromAgentState` counts it (approval → `pendingPermissionRequestCount`, question or exit →
`pendingUserActionRequestCount`), so the relay's attention list and badge include it. Pushes follow the account's
channel switches (`terminal_waiting` the request switches, `session_ended` the ready switch) as last read: each push
starts a `bootstrapAccountSettingsContext` refresh in `fast` mode (cache first, network in the background), so neither
the ready event nor a session write waits for the relay. A failed refresh keeps the cached settings and backs off on the
relay reconnect policy; a success, a forced refresh, a required minimum version or a socket reconnect tries the relay
at once. The runner reads only the notification choices and the idle
limit below; the CLI got its environment before and gets none of the account's settings.

**Running turns, the sidebar's groups and idle stop (CLI 0.3.32 / app 0.3.35; running time since CLI 0.3.33 / app
0.3.36).** The reporter also records each turn on the session through the canonical turn lifecycle (`beginTurn` at
the first sign of work or a prompt, `completeTurn` when the CLI is idle again with no background work left; the session's end cancels one left
open). The app shows a terminal's turn like a chat's: `latestTurnStatus: 'in_progress'` stays live through the
runner's heartbeat (`activeAt`), so the row shows its spinner, and "finished, not yet opened" comes from the ready
cursor. The heartbeat itself says `thinking: false` (0.3.32 said `true` while a turn ran): a thinking heartbeat
touches the open turn, and the server's `latestTurnStatusObservedAt` for an open turn is its last update, so without
touches it stays the turn's start, which `resolveRunningTurnStartedAt` reads and the row shows as its running time
(`2m 54s`, `components/sessions/workState/runningTurnClock.ts`) in place of how long ago. Before 0.3.32 terminals never
showed as running. The sidebar's explorer has three groups above the folder tree (`components/sessions/shell/overview/`;
they replaced the one 「最近」 box in app 0.3.97): 「待处理」, the sessions whose row has something for the user (a
request, a failure not yet looked at, a finished turn not yet opened) or that they asked to keep there (offered here
whatever `sessionListAttentionPromotionModeV1` says, which is about the List layout's band), the most pressing reason
first; 「运行中」, the sessions at work, the longest turn first; 「空闲」, all the others, stopped ones included, the one used
last first (「最近」, five at most, in app 0.3.97 and 0.3.98). Every session is in one group, so the counts beside the
titles add up to all of them. A session's group follows the mark its row shows (`rankSessionOverviewCandidate` over
`resolveSessionListRowAttention`), so the two never disagree. A group shows five rows, and 20 more with each press on
「再显示 N 个」; an empty one is not drawn. Its row has the mark, title, project and time on one line, and says below what a
waiting session waits for, by which agent and where (on a phone every row has the second line). In the tree a
very compact row says a finished turn, a request and a failure in words where
the time is (a `StatusPill` with the row's status text, «待查阅» / «需要权限» / «需要操作» / «错误»), not only by a dot; from app 0.3.47 a quiet row whose latest finished turn the user has opened says «已查阅» there in plain neutral text (`resolveSessionTurnCompletionSeen` in `sessionListReadyForReview.ts` decides seen or unseen; rows with a second line keep their path). From app 0.3.51 the pet companion's tray (the desktop overlay's bubbles and the in-app companion) asks the same owner with the row's own input (`buildSessionTurnReviewInput` in `buildSessionListRowModel.ts`, then `isSessionListReadyForReview`): a running turn's bubble shows the app's spinner, which settles into a check when the turn finishes (`StatusTransition`); the bubble then carries the «待查阅» pill and stays until the session is opened (before, a finished turn showed as waiting with a clock). Both read the newer of the transcript's and the session's ready event (`resolveLatestReadyEvent`): a session not on screen gets new events as session fields only (realtime projection) while the transcript kept from an earlier visit stays behind, so before 0.3.51 a session's next finished turn after the user had opened it once showed neither «待查阅» nor unread in the list. A session open on screen marks itself seen up to the newest seq the app knows for it, its record's or its list row's (`useSessionViewShellSessionSeq`, used by `SessionSurfaceViewedLifecycle`): a session with no transcript on screen, which is every session since each shows its CLI's terminal, takes realtime message updates as list-row patches only, so before app 0.3.55 a turn that finished while its session was open in front of the user stayed «待查阅» until the session record was refreshed. The groups' rows are the list's own rows (`SessionListRowModelBoundary`, live through the row store; no drag,
drop or bulk selection: a click opens the session). They scroll with the tree (which, in a browser, keeps its place when they change
height out of sight: `overview/useHoldTreePlace.ts`), each folds with its header (collapse
keys `overview:needs-you`, `overview:working` and `recent`), and they show only in the explorer's Sessions view, not while searching (the List layout keeps
its own attention and working bands). What the user types counts as use (app and relay 0.3.44): Enter in an app's view of a
session's terminal (`useSessionEmbeddedTerminalPty`, attach views only, not the folder's shell) calls `POST
/v2/sessions/:sessionId/terminal-input` (`sync/ops/sessionTerminalInput.ts`, one request per session at a time); the
relay sets the session's `meaningfulActivityAt` by its own clock, as a sent chat message does, and sends
`update-session` to the owner's devices, so the groups, the list order and the row's time follow the conversation the
user types into on any device, whatever its runner reports (runners before CLI 0.3.32 report no turns, and they send
no ready event for a turn that ends with a background shell). A relay without the route answers 404 and the session
stays dated by its runner. Since app 0.3.42 an explorer folder row shows the row's working spinner in place of its
open-session dot while a session below it runs a turn, open or closed (`explorerSessionIds` on the folder header;
`useExplorerFolderWorking` reads each session's row attention state through the rows' own
`deriveSessionListRowAttentionState`, so the folder spins exactly when a row below shows its working spinner and not
for a request waiting on the user; one look per store change, clock tick and background-work setting serves every
folder), and its accessibility label says so. Like session rows in a list of ordinary size, a folder spinner in the
render buffer just out of view keeps turning; a hidden window, an inactive list and reduced motion stop it.
The runner stops its session the way the app's stop does (`killSession` termination) once, for the account's
`sessionIdleStopAfterMinutes` (default 180, `null` never; Settings › Session › Runtime), the CLI has shown its input box
with nothing running, no prompt and no background work (`quietSince`: armed only by an observed idle state, and
disarmed by `unknown`, which a follower reports when it cannot read what the CLI shows or does not know it, e.g. a
dialog the user opened) and nobody has typed into a view of it (`terminalInputActivity.ts`: the latest tmux
`client_activity` of the clients showing the runner's pane, looked at every minute while the CLI is quiet and kept, so
closing the view right after typing still counts; opening a view counts too. A view opened, typed into and closed
between two looks just as the limit runs out is not seen: that loses at most an unsent draft, not the conversation.
tmux's `window_activity` cannot stand in, since Claude redraws its idle screen every minute). Settings are read after that look and
refreshed at most once per cache lifetime; whatever cannot be told (settings never read, the CLI's state, typing
outside tmux) keeps the session running. Reopening resumes the same conversation. Runners keep the CLI version they started with, so a session gets
all of this once reopened on a newer CLI.
In the app, every `update-session` passes `announceTerminalWaitStart` (`sync/engine/socket/terminalWaitNotifications.ts`)
before it patches the session's list row: a pending count turning non-zero there (the row is what the app keeps for
every listed session, open or not) is the cue to decrypt that update's `agentState`, and a `terminalWaiting` in it
raises a `terminal-wait` local notification (approval, question, or exit with its code); a chat session's request
keeps its own notification. The session's ready cursor (`latestReadyEventSeq`) raises the "finished" one for every
session, once per ready event whichever of the cursor and the transcript comes first (`claimReadyNotification`); a
session whose transcript the app applies live is left to the transcript, which carries the reply's text.
`ActivityLocalNotificationRuntime` skips a notification for the session on screen in a focused window.

A chat of an older version may have recorded its agent's own account directory in `nativeAgentEnvironmentV1` (non-secret). `resolveSessionRuntimeSnapshot` restores it before spawn environment validation when the session is reopened, with explicit incoming overrides taking precedence. `sessionNativeEnvironment` owns the allowlist also consumed by durable respawn descriptors; arbitrary shell variables and credentials are never copied into metadata.

### One conversation, one running session

A conversation runs in one session at a time: two CLIs would write one transcript. Nor may anything take its file away
under an agent. `findConversationHolder` is the one owner of the question which running session holds a conversation. It
asks the relay what each running session of the same agent shows now (`readShownConversation`): the metadata follow
`/clear`, `/resume` and `/new`, what the daemon remembers from the start does not. The daemon asks it before a start that
resumes a conversation, before the agent's own copy of one is deleted, moved to the trash or brought back, and before a
linked conversation is taken over:

| A running session | Start | Delete, trash, bring back | Take over |
| --- | --- | --- | --- |
| shows the conversation | refused (`session_open_elsewhere`) | refused | stops that session if the user says so |
| started with it, and its record cannot be read | refused (`session_open_elsewhere`) | refused | refused |
| may show it: its record cannot be read now | refused, to be tried again (`session_state_unknown`) | refused | refused |
| may show it: the relay has no such session any more | goes on, with a warning in the log | refused | refused |

So the remembered conversation is enough to refuse something, never enough to stop a session for it; only for a session that
has named no conversation yet does it count as the one shown. A process that cannot be told to have ended counts as running.
One whose session was deleted for good at the relay is seen in no app: `piggercode daemon list` shows it and
`piggercode daemon stop-session <id>` ends it.

A refused change to the agent's copy has the error code `internal_error`. The app takes `provider_unavailable` and
`invalid_request` for "this agent keeps no copy" and would go on to delete the session at the relay.

### Sessions the daemon opens again

After a crash, for another account, or for a restart on a newer CLI the daemon opens a session again by itself. It then
takes the conversation the relay names, not the one it remembers from the start (`buildSessionReopenOptions`,
`SpawnSessionOptions.rememberedResume`; the remembered one counts only while the relay names none). While the relay cannot be
read nothing is opened, and a crashed session is tried again later. The first prompt and what else belongs to one start only
are not repeated.

That a runner has ended the daemon learns from its exit report or, when it was killed, by looking at its process once a
minute. A process that has ended but that its parent has not collected counts as ended (`isProcessRunning` in
`daemon/processRunState.ts`): tmux 3.3 now and then never collects one.

`piggercode daemon restart-session-runners` moves running sessions to the installed CLI, since a runner keeps the version it
started with. A session is restarted only when it is idle, that is when all of these say so:

- the daemon: no turn under way, nothing else that keeps it busy (`resolveSessionRunnerActivityDisabledReason`), asked again
  right before the stop;
- the relay: the last turn is over and no background run works (`isSessionIdleAtRelay`). It knows a turn that began while no
  daemon ran. When it cannot be read the session counts as busy.

Then the runner is stopped, and once its process is gone the session is opened again. Text typed but not sent is lost, and
so is a round of an audit that runs while the agent itself is idle; the audit is marked as interrupted. `--dry-run` only says
what would happen, `--on-update on` (off by default) does it whenever the daemon starts on a newer CLI.

Limits: a turn a crashed runner left open, or one that ended while no daemon ran, counts as under way until the next turn of
that session ends; a restart within the second after `/clear` may still open the conversation before it. Up to CLI 0.3.87
the command refused every session: it asked for a start mode that no session has any more.

### Machine state

```mermaid
graph TB
    subgraph "Machine Metadata (static)"
        M1[host]
        M2[platform]
        M3[CLI version]
        M4[paths]
    end

    subgraph "Daemon State (dynamic)"
        D1[pid]
        D2[httpPort]
        D3[startedAt]
        D4[shutdown info]
    end

    subgraph "Sync Targets"
        Server[(Server)]
        Local[daemon.state.json]
    end

    ApiMachine[ApiMachineClient]

    M1 & M2 & M3 & M4 --> ApiMachine
    D1 & D2 & D3 & D4 --> ApiMachine
    D1 & D2 & D3 & D4 --> Local

    ApiMachine --> Server
```

- **Machine metadata** is static info (host, platform, CLI version, paths).
- **Daemon state** is dynamic (pid, httpPort, startedAt, shutdown info).

The daemon updates these via `ApiMachineClient` and mirrors local state into `daemon.state.json` for control/diagnostics.

## RPC and tool bridge

```mermaid
sequenceDiagram
    participant Mobile
    participant Server
    participant Daemon
    participant Session

    Mobile->>Server: RPC: spawn-session
    Server->>Daemon: Forward via Socket.IO
    Daemon->>Session: Spawn process
    Session-->>Daemon: Running

    Mobile->>Server: RPC: bash "ls -la"
    Server->>Session: Forward via Socket.IO
    Session->>Session: Execute command
    Session-->>Server: Result
    Server-->>Mobile: Result

    Note over Mobile,Session: All RPC flows through Socket.IO<br/>No direct REST exposure
```

RPC is used to send commands over the Socket.IO connection:
- Sessions register RPC handlers (e.g., `bash`, file read/write, `ripgrep`).
- The daemon registers a spawn-session handler so the server/mobile client can ask it to start a local session.

This mechanism allows the server and mobile clients to drive local actions without exposing a broad REST surface.

The daemon also registers the session handler set at machine level, so `${machineId}:bash` runs a
shell command on that machine for any client of the account (the app uses it, for example, to read
environment variables); its working directory goes through the machine's filesystem access policy
(`PIGGERCODE_MACHINE_RPC_WORKING_DIRECTORY`, the whole OS user when unset).

### Actions that wait for an approval

**Settings → Actions** can make an action wait for an approval, separately for the buttons of the app, agents, MCP
clients and the command line. Nothing waits by default. A button in the app asks with a dialog. A call from anywhere
else stores an encrypted request in the account (artifact kind `approval_request.v1`) and does not run:

- The app's inbox lists the request and shows the action with its input. It does not run it.
- `piggercode session approve <approval-id>` and `session reject <approval-id>` answer it. The approved action runs in
  that process, on that computer, with the input the request stored.
- A caller that needs the result at once, such as `session list`, waits for the answer without printing anything; the id is
  in the inbox. The others return `approval requested: <approval-id>`.
- An agent is told that the user decides, not which command approves. The command itself is not refused in an agent's
  shell. Turning **Answer approval request** off for the command line under **Settings → Actions** refuses it there for
  everyone.

### Computers that run no agents

Agents (Codex, Claude Code) run on the account's servers. A computer connected through the desktop
app runs none. It lends the servers its folders and its commands instead. Its background service says
so: every install the desktop app performs names the app in the service definition
(`PIGGERCODE_DAEMON_SERVICE_BUNDLE_ID`), the default-following service as well as one for a further
relay, which is also desktop-managed (`PIGGERCODE_DAEMON_SERVICE_MANAGED_BY=desktop`). A terminal
install has neither.

- **The computer decides.** `daemon/agentHosting.ts` reads those markers. The daemon publishes
  `agentsHosted: false` in its machine metadata, and its `spawnSession` refuses every session start with
  `AGENTS_NOT_HOSTED`, whoever asks: the app, an agent's `session.spawn_new`, a handoff or an
  automation. Shared folders and remote commands are unaffected. Machines that do not report the field
  (servers, older daemons) run agents as before.
- **The app never offers it.** One predicate, `isMachineAgentHost`
  (`sync/domains/machines/identity/machineAgentHost.ts`), is false only for such a computer, and
  `isMachineLaunchTarget` adds it to launch visibility. The predicate filters the places a session is
  started, moved or attached to a machine:
  - new-session targets: `useLaunchSelectionMachines`, the picker's per-server options, the selector
    buckets and the default pick;
  - `canAttemptMachineSpawn` and handoff targets;
  - the session explorer (which lists such a computer in neither its Sessions nor its Files view: the
    folders it shares show on the server), provider-history browsing and the primary machine of
    settings screens.

  On the computer's own screen there is no session launch, agent list, tools entry or agent probe.
  Its machine rows show no agent icons, and Updates lists only its PiggerCode CLI.
- **Its own agents are left alone.** Detection (`detectCliSnapshotOnDaemonPath`) reports no agent CLI
  there and never runs one to find out, so no app version lists them. Every action on the agent CLI
  capabilities — install, update, the probes that would run them — is refused with
  `agents-not-hosted`.

### Remote commands for agents

Agents run commands on another machine of the same account through the `machine.command.run` action
(MCP tool `machine_command_run`, directly exposed to session agents). The caller's
`createCliActionDeps.machineCommandRun` sends `daemon.machineCommand.run` to the target machine
through the relay like any machine RPC (account-scoped, encrypted); the target's
`registerMachineCommandHandlers` runs it.

- **Off until the machine allows it.** The target refuses (`remote_commands_disabled`) unless its own
  device-local settings say `remoteCommandsEnabled: true`. It is read on every call, so turning it off
  takes effect at once. The switch gates this agent path; the machine-level `bash` RPC above is a
  separate, older surface that it does not change.
- **One switch, two ways to change it.** On the machine, `piggercode machine remote-commands
  on|off|status`. From the app, the machine screen's switch sends `daemon.machineCommand.settings.get`
  and `daemon.machineCommand.settings.set` to that machine, which works only while it is online and
  asks for confirmation before turning it on. Both go through `writeRemoteCommandsEnabled`, so the
  value stays in the machine's own settings file; the daemon log records each change made from the
  app.
- **Same execution as `bash`.** The command runs in the platform's default shell as the daemon's user
  through `executeShellCommandRequest`; a non-zero exit is a result (`success: false` with its
  `exitCode`), not a refusal. `cwd` may be absolute, `~/…` or relative to the machine's default
  directory, and must pass the same filesystem access policy.
- **Timeouts come from the relay.** The default is `MACHINE_COMMAND_DEFAULT_TIMEOUT_MS` (the `bash`
  default). The maximum stays `MACHINE_COMMAND_REPLY_ALLOWANCE_MS` under the relay's default forwarding
  ceiling (`RPC_FORWARD_DEFAULT_MAX_TIMEOUT_MS`), and the caller waits for the command's timeout plus
  that allowance. A machine that is offline or predates the method fails with a message saying so.
- **Audit.** The target writes each run (directory, command length, exit code; not the command text)
  to its daemon log file.
- **Results that arrive after the turn (Codex).** Codex calls MCP tools from scripts that hand control
  back to the model after a while, so the model can end its turn before a slow command (or one waiting
  on approval) returns. The app-server runtime keeps the MCP calls still running when it closes the turn
  (`backgroundMcpToolNamesByItemId`); when one completes it shows the result on the call and enqueues a
  session-generated `background_tool_completion.v1` notice (steering a running turn, or starting the next
  one), so the agent reports the result without the user asking. User-stopped turns are not followed up.

### Shared folders

A computer of the account shares chosen folders with another machine (the server), so that agents
running there work on the computer's files; their builds, tests and git run on the computer through the
remote commands above. The computer is Linux (sandbox: bubblewrap) or macOS (sandbox: Seatbelt, through
the system's `sandbox-exec`); the server needs sshfs and an SSH address the computer can reach.
Protocol: `packages/protocol/src/folderShare.ts`.

- **The computer owns its shares.** `integrations/folderShare/computerShares.ts` keeps them in the
  computer's settings (`sharedFolders`, each folder relative to its home, and per server
  `sharedFolderServers`) and keeps one connection per shared folder, started with the daemon
  (`registerFolderShareHandlers`, disposed with the machine client) and started again 15 s after it
  ends. The app's machine screen lists, adds and removes shares with `daemon.folderShare.list|add|remove`
  on that computer while it is online; `list` reports each share's state (`connecting`, `connected`,
  `retrying` with the last error).
- **The server accepts the computer.** Adding a folder sends `daemon.folderShare.accept` to the server
  through the relay (`callMachineRpc`, with the daemon's account credentials) carrying the computer's key
  (`<PiggerCode home>/shared-folders/id_ed25519`, made once with ssh-keygen). The server
  (`acceptRequest.ts`) refuses without sshfs or without `sharedFoldersSshAddress` (set there with
  `piggercode machine shared-folders address <host[:port]>`). Otherwise it writes one line into its
  user's `~/.ssh/authorized_keys` (`acceptedComputers.ts`): `restrict` plus the forced command
  `piggercode machine shared-folders serve --label <label>` through the managed install's `current`
  binary (`<PiggerCode home>/cli/current/piggercode`, which updates repoint — `serveCommand.ts`, whenever
  this CLI runs from its managed install by the K5 decision, also under the background service's
  bundled JS runtime, and only if that binary is there to run), the bare ed25519 key, and the comment
  `piggercode-shared-folders:<machineId>`. That line is the only record of an accepted computer; a
  computer keeps its label, and a new computer's label comes from its host name. Nothing rewrites
  these lines on its own: a line an earlier version wrote with its own versioned path is replaced when
  the computer is accepted again (or by hand). The answer gives the SSH user, address and the server's host keys, which become the only
  keys the computer trusts for it (`<PiggerCode home>/shared-folders/known_hosts`).
- **One connection per folder, made by the computer.** `folderConnection.ts` runs sftp-server in a
  sandbox that keeps it inside the shared folder (`sharingTools.ts`) and pipes it to `ssh <server>
  "mount <folder><TAB><location>"`. On Linux that is bubblewrap, holding only the shared folder: system files
  read-only, no network, no other processes, a one-line passwd and group. On macOS it is a Seatbelt
  profile (`seatbeltProfile.ts`, passed to `sandbox-exec -p`) that denies everything it does not name:
  the shared folder by its real path, the attributes (not the contents) of the folders above it, and
  the system files sftp-server starts from; no network. Seatbelt checks paths, so a hard link is the
  escape to rule out: macOS refuses to link a file the sandbox cannot read. Checked on macOS 14 and 26
  by driving the sandboxed sftp-server the way sshfs does. Files under the person's Desktop, Documents
  or Downloads also need macOS's own permission for PiggerCode. The forced command (`serve.ts`) mounts it
  where the user placed it in the server's home, naming the mount `piggercode:<label>:<folder>` so the
  server can tell its shared folders and whose they are wherever they sit; it never mounts over files,
  nor in or over a folder another computer shares there. A computer from before locations asks for the
  folder alone and gets `~/local/<label>/<folder>`, mounted with `sshfs -o passive` on that same
  connection for as long as it lasts (a dead one is cleared by the next connection); one that moves out
  of `~/local` leaves no empty folders there.
- **A placed folder keeps one mount across its connections** (`persistentMount.ts`, since 2026-11-28).
  Remounting on every reconnect left each program working in the folder (agents, shells, tmux panes) in
  a folder that no longer existed (`getcwd` fails; Codex's `/permissions` broke on it), and connections
  drop many times a day. So one `sshfs -o reconnect` per mount path runs on its own, started by the first
  connection; its `ssh_command` is a small script (`attach.sh`) that joins the computer's connection
  waiting on the mount's socket (`piggercode machine shared-folders attach --dir <dir>`, the managed
  install's `current` binary) and fails at once while none waits, which sshfs turns into EIO. Each
  `serve` offers its connection on that socket, and the state lives in `<PiggerCode home>/shared-folders/
  mounts/<hash of the path>/` (`state.json`: the sshfs process and boot, the device, the folder and the
  folders made for it; `owner.json`: the `serve` carrying it), changed only under that directory's lock
  (`withJsonOwnerFileLock`). A new connection asks the mount a question only the computer can answer
  before it offers itself, so the probe can only travel through the connection already there: one that
  answers (or that data came through meanwhile) keeps the mount, and the new one is refused as before; a
  stalled one is ended by ending its `serve` (stage 1), and the mount itself is replaced only when sshfs
  does not answer either (stage 2), as is a mount whose sshfs is gone, one serving another folder, or a
  passive mount from before that no longer answers. The watchdog of the carrying `serve` does the same
  (progress = bytes that came from the computer). While the computer is away, files fail at once with
  EIO, the folder stays, and files opened before the drop must be opened again. Not covered: a home
  whose PiggerCode folder sshfs cannot carry in its options (a space, comma or backslash in the path) keeps
  the passive mount; a wedged sshfs is replaced only when the computer connects again.
- **Where it shows.** The app asks when sharing, with the folder's own name beside the server's other
  folders prefilled (`~/code`), and can move it later (the same `DAEMON_FOLDER_SHARE_ADD` with another
  `at`: its connection ends and a new one mounts it at the new place). **The server agrees to each
  place**: the computer sends the whole set in its account-authenticated `DAEMON_FOLDER_SHARE_ACCEPT`
  (on share, move and stop; a stop withdraws the place before its connection ends), and the server
  writes them into the key's forced command (`--place`). That line in `authorized_keys` is the record:
  `serve` reads it, with the parser the agreement uses (`listAcceptedComputers`), when a mount is
  asked for and again just before mounting, so the key alone can mount only at a place agreed now.
  One rule for a place, `serverLocation.ts`: inside the home, never a hidden folder (`~/.ssh`,
  `~/.config`), never `~/bin` or `~/local`, no quote. A new place must also be free of symbolic links
  on disk (`serverPlace.ts`), empty if it is there already (a mount would hide its files), and apart
  from the computer's other places and from every other computer's; `serve` checks the place on disk
  again once no dead mount of the computer hangs on the way. A share from before places moves to its
  folder's own name when the computer's daemon starts (the same move the app makes, once the server
  agrees); it stays under `~/local` while the server refuses that place, cannot place shares or does
  not answer, and on a server from before places a new share goes there too. When a computer that
  cannot place shares ignores the place asked for, the app says so instead of seeming to have moved it. When a place is no longer agreed (the share
  moved or stopped), its mount ends: the server's daemon ends it once it accepted the new agreement
  (trying again while the mount is busy, and once when it starts), and so does `serve` when its
  connection ends; the folder there goes once empty, with the folders made for it, never through a
  shared folder mounted there since. A connection that only dropped keeps the mount and its place. A
  stop the server never heard of leaves the mount (failing with EIO) until the next agreement change. It writes nothing to stdout, which
  is the connection. Neither side forwards ports, and nothing listens on the computer.
- **One reader of the mount table.** `sharedFolderMounts.ts` lists the shared folders mounted on the
  server (tagged sshfs mounts anywhere in the home, legacy ones under `~/local/<label>/`), by the home
  as named even where the home is reached through a symbolic link (the mount table names real paths).
  `serve`, the agreement, the file-browser roots, the agents' prompt and the guards below all read it.
- **A folder that stops answering never holds the daemon.** When a computer sleeps or drops, its mount
  hangs, and anything started in it (a process's working directory, a stat, a realpath) waits until the
  connection is ended; in the daemon that held every request for hours. So the daemon checks a path first
  (`checkSharedFolderPath`, `sharedFolderHealth.ts`: a separate `stat` from `/` of a name only the computer
  can answer, at most 5 s, one at a time per folder, an answer standing 10 s and a missing one only until
  its probe is gone) before git and other SCM commands, shell commands and session spawns there (their
  folder and the tmux socket folder they are given), and refuses with the computer's name while the folder
  does not answer. git in a shared folder starts from `/` with `-C`, so a folder dropping right after the
  check cannot hold the daemon either, and a timed-out SCM command answers at once.
- **Every path of a file request passes the same check.** It sits in the one authorization those paths go
  through (`filesystemPathAuthorization.ts`: reading, writing, listing, renaming and deleting, uploads and
  downloads, searches and diffs, project icons, review comments, the file browser, terminals, remote commands),
  before anything touches the path or resolves an allowed folder that lies in a shared one. A caller limited to
  some folders hears which computer is away only for a path within them. A folder that holds a shared folder is
  listed as usual, the shared one by its name alone and a link without following it; a tree stops at it, and an
  archive that would leave it out fails. The mount table and `authorized_keys` are read for a request, never for
  each of its paths (`readSharedFolders`). Outside that authorization, a project's prompt assets are asked for
  first too (they are read synchronously), and a model probe runs in the closest folder that is not away.
- **A place with nothing mounted is the computer away, not an empty folder.** While a computer is not
  connected, the place it may mount a folder at (its line in `authorized_keys`, read with
  `listAcceptedComputers`) is a plain folder of the server. The same check counts a path there as that
  computer's folder and refuses with its name: a session started there would work in an empty folder
  instead of the computer's, and a folder or file made there (a session's working directory, the file
  browser) would keep the share from mounting again, since `serve` never mounts over files. Seen on
  2026-11-18: sessions reopened while the computer slept left folders behind in its place, and every
  reconnect was refused until they were removed.
- **Source control in a shared folder is read on the computer.** git over the mount takes minutes on a
  large repository: every stat is a round trip, and the index's stat data never matches the server's
  view, so git reads every file again. The SCM command cap ended it, and the review panel showed only
  "Failed to read repository status" (2026-12-04). So the SCM route (`runScmRoute`, through
  `routeScmInSharedFolder` in `scm/rpc/sharedFolderForward.ts`) places a call as written
  (`locateSharedFolderPath`: the mount table and `authorized_keys`, nothing touches the mount). A read in
  a mounted shared folder goes to the computer that shares it as `scm.sharedFolder.read`
  (`callExactMachineRpc` to the machine its `authorized_keys` line names). The call is over before the
  app stops waiting: by `resolveScmRpcTimeoutMs` less 5 s, the app's own deadline less the way back. Each
  stage gets only what is left of that, and none starts once it has passed; the lookup of the machine's key
  is stopped at it even while an answer is still coming in (`withinMachineRpcDeadline`). The reads are the ones
  `scmSharedFolder.ts` lists: describe, snapshot, file and commit diffs, log, branches, stashes and worktree
  enrichment. Anything else there is refused (`FEATURE_UNSUPPORTED`) without running git, and so is a
  change elsewhere that would act on a place in a shared folder: removing a worktree there, or making a pull
  request's worktree from a checkout there. The answers offer only reads: write, worktree, hosting and
  pull-request capabilities are off, and a
  snapshot carries no hosting provider or pull request, so the panel shows the repository read-only. A
  place with nothing mounted gets the not-connected refusal above, and under restricted roots every call
  in a shared folder is refused. A place travels as the folder, named as the computer's settings name it,
  and a `/`-separated path inside it (`.` for the folder itself). Paths come back the same way, so neither
  side's absolute paths cross; the server forms its own project key. A place is known by its path as
  written, or as spelled through the home's real path. A link elsewhere on the server that leads into a
  mount is not followed, since that would touch the mount, so a call through one runs here as before.
  A repository here whose worktree lies in a shared folder reads that worktree's status, and resolves its
  path, only while the folder answers (`worktreeStatusEnricher.ts`, `repository.ts`).
- **The computer serves only a repository inside the folder it shares.** On the computer,
  `scm/rpc/sharedFolderServe.ts` runs the read through the same route as its own handler, and only:
  - while Remote commands are on there, since git runs the repository's own configuration (hooks,
    filters, fsmonitor);
  - in a folder it shares;
  - at a real path inside that folder's real path, the boundary of the sandbox the folder is served from;
  - in a repository wholly inside the folder: its root and where it keeps its history (for git its git
    and common directories, for Sapling its `.sl` and the store a shared checkout reads,
    `.sl/sharedpath`), all of them existing. A guard in `runScmRoute` checks this for the repository it
    finds, before the read runs; the repositories nested in it (submodules) are not checked. Of those the
    server gets no content: a patch for the server shows a submodule by its commits only, whatever the
    repository configures (`diff.submodule=short` in `runScmCommand`, inside
    `runScmCommandsForSharedFolderRead`). Git still reads a submodule's own repository, also one outside the
    folder: the status can mark a submodule as changed, and a patch of the changes not yet recorded can show
    its commits. Remote commands already let that server run any command here, so this is not guarded
    further. Read on the computer itself, the repository's own setting holds.

  A snapshot asked with its worktrees' status (`includeWorktreeStatus`) gets it for the worktrees inside
  the folder; the others keep none (`ScmBackendContext.readableWorktree`). A remote whose address is a
  path on the computer keeps only its name, and a refusal writes the computer's home as `~` and the
  folder's real place (the folder may be a link out of the home) as `~/<folder>`. When the server stops
  waiting (its deadline passes and it sends `CANCEL`), the computer ends the read: the command running ends
  with the processes it started (filters, hooks: `killProcessTree`) and no other starts
  (`runScmCommandsForSharedFolderRead`). Other SCM calls run on when the app stops waiting, each command to
  its own time limit (`runScmCommand`); one that runs out of time or past its output limit answers at once,
  and its processes end the same way in the background, once. A process git leaves behind when git itself has
  already exited (one a hook or filter started in the background) is not reached: with git gone, the process
  tree no longer leads to it, as when git runs in a terminal. An older computer answers `METHOD_NOT_AVAILABLE`
  or `METHOD_NOT_FOUND`, which read as asleep, offline or too old.
- **An agent that may only look searches there too** (`sharedFolder.search`,
  `packages/protocol/src/sharedFolderSearch.ts`). It is admitted like a read of source control
  (`admitSharedFolderRequest.ts`: the switch, the share, a real path inside the folder) and asked the same way
  (`askSharingComputer.ts`: the deadline, restricted roots, the refusals). A request names the folder, the project in it
  and what to look for: a pattern, or the names of files, in one place of the project. It carries no program options.
  `serveSharedFolderSearch.ts` runs the ripgrep that PiggerCode brings along and no other, without its settings files,
  without following links, never in `.git`. ripgrep starts at the real path of that place, which must lie in the project
  itself, so a link leads neither out of it nor past what the agent may not read. What it found is then compared once more
  with what the agent may not read, file by file (`pathPatterns.ts`): ripgrep compares bytes, so by itself it would show a
  forbidden file whose name is written with other capitals or accents than the rule. An answer ends after 40,000 bytes
  with a note that there is more. The search ends when the caller stops waiting. It runs nothing of the repository.
- **No synchronous filesystem call on a user path in the daemon.** A path a request names may lie in a
  mount that hangs, and `realpathSync`, `statSync` or `existsSync` on it would stop the whole event loop
  (every terminal stream, the connection to the relay) until the mount's connection ends. The request
  paths (`authorizeFilesystemPath`, `validatePath`, `validateMachineBrowsePath`, the path mutations, the
  SCM `resolveCwd`/`normalizePathspec`, the capability probe's working directory) therefore resolve with
  `fs/promises`, so a hung path holds only that request. `userPathEventLoop.test.ts` pins this. A call
  that waits on a hung mount still occupies one of libuv's worker threads, which is why the guard above
  runs first wherever it applies.
- **Their files stay theirs.** The server's daemon refuses to delete, rename or replace a shared
  folder, or a folder holding one (`pathMutationHandlers.ts`), before anything resolves or stats the
  path: that would act on the computer's own files through the mount (and through a dropped
  connection's, wait for it). What is inside a shared folder changes as anywhere else.
- **Agents on the server are told.** On a machine with accepted computers,
  `sharedFoldersPromptBlocks.ts` tells native terminal sessions where each mounted folder lives,
  how to find later mounts (`findmnt`, source `piggercode:<label>:<folder>`, the folder URI-encoded),
  and to run repository scans and builds on the owning computer over `ssh <computer>`.
  A background run that only looks cannot use `ssh`; it has a search instead ([Runs that only look](#runs-that-only-look)).
- **Pickers offer them first; the explorer marks them.** The server lists the folders mounted on it
  among its file-browser roots (`DAEMON_FILESYSTEM_LIST_ROOTS`, after its own; `sharedFolderRoots.ts`:
  its shared mounts, named by where they are, `~/code`, and whose they are — the root's
  `sharedFolder`). The folder browser shows each one where it sits (a root inside another root is
  not listed again at the top: one path in two rows confuses the list), and every folder picker
  (`PathSelectionList`: new session, handoff and the rest) lists them above favorites by that name,
  one press each. The sidebar explorer marks such a folder where it sits in the server's tree (a link
  mark, its computer in the label read aloud), and offers no rename or delete for the shared folder
  itself (the server refuses them anyway, also before its roots answered); its roots are asked when
  the explorer first shows the server and again on Refresh (`explorerDirectoryListings.ts`).
- **Coming back after a drop.** A share whose connection had been working for at least the retry
  interval (15 s) connects again at once when it ends — a restart or a network change; an attempt that
  fails sooner waits the interval, so a server that keeps refusing is not hammered. On the server, a mount
  that still answers belongs to a live connection and the new one is refused; a mount left hanging by
  a dropped connection (the folder's own, or one the folder lies in, from a share since removed) has its
  FUSE connection aborted (`/sys/fs/fuse/connections/<n>/abort`) before it
  is unmounted and mounted again. Until then nothing touches the path except a 5 s `stat` that is never
  waited on longer: a request that sshfs already took holds its caller, beyond SIGKILL, until the abort
  (mkdir there fails). Without the abort, the old sshfs unmounts by path when its transport
  finally closes, taking the new mount with it while anything still held the old one. Only an sshfs
  that was already exiting before the abort can still do that; the new connection then ends and the
  computer connects again. Recovering such a mount needs the server's fusectl
  (`/sys/fs/fuse/connections`); without it the new connection is refused with the reason.
- **Stopping a share** ends its connection, so the server unmounts it. The server keeps the computer's
  key line, which can only mount into that computer's own folder.
- **`ssh <computer>` from the server** (`shellLink.ts`, `shellServe.ts`). While remote commands are on
  (the consent for the account's other machines to run commands here), a computer keeps one spare
  connection to each server it shares folders with: `ssh <server> shell`, through the same key and forced
  command. It announces the computer's user and the host key of a user-level sshd; the server pins that
  key, answers with its own client key (the only key that may log in), and waits on
  `~/.piggercode/shared-folders/shell/<computer>.sock`. On the server, `ssh <computer>` reaches that
  socket through its ProxyCommand, `piggercode machine shared-folders connect <computer>` (the server
  writes the alias to `shell/<computer>.conf`; the top of `~/.ssh/config` includes `shell/ssh_config` once, so
  the alias's settings come first). The proxy waits for a missing, closing or busy spare. Other local
  socket errors immediately return 255 with the reason on stderr, before the remote command starts.
  On Linux, Bun 1.4.2 can report `ECONNREFUSED` even for local permission failures. The proxy checks
  that first refusal against a path that cannot exist (`/proc/self/fd/-1`). A second refusal there
  indicates a possible local sandbox restriction. For local permission failures, agents can request approval to retry that same
  SSH command outside the sandbox where policy permits. Only after the proxy connects does the
  computer start `/usr/sbin/sshd -i` for that one SSH connection, after checking remote
  commands are still on, and open the next spare. The alias shares no master connection (`ControlMaster no`,
  `ControlPath none`, whatever the rest of the config says): every `ssh` takes
  a fresh spare, so turning remote commands off stops the next command (one already running finishes).
  Each computer's host key is pinned in its own `shell/<computer>.known_hosts`. Remote Login stays off and
  nothing listens on the computer. A spare that drops comes back like a share, and since CLI 0.3.29 so does one
  whose `ssh` failed before the server answered (exit 255: network gone, timed out); a server that answered it is
  too old for `shell` is asked again only when the shares change. (Before 0.3.29 a drop during that first answer
  was taken for an old server, leaving remote commands off until the computer's daemon restarted.)

An agent's own terminal asks for approval on its screen. What asks through PiggerCode is a
background run that a session hosts. In the current development CLI, UI permission responses
to it settle through `PermissionRequestCoordinator.completeRpcResponse`, including detached late responses
and requests present only in Agent state. Provider waiters, cached late decisions,
and response side effects advance only after the existing Agent-state write
acknowledges request completion. A failed write reaches the RPC caller while the
request remains retryable and independent pending requests remain intact. Requests
present only in Agent state keep their existing behavior without caching a provider
decision. Pre-effect provider decisions use this same acknowledged writer. A failed
response is not queued for later permission execution. Lifecycle cancellation
retirements instead durably admit the exact completion. Automatic decisions without an outstanding request publish
history without blocking provider progress.

Metadata and Agent-state retries use the current managed socket on every attempt.
Reconnection can therefore finish the same operation within its existing retry
budget.

A reset also retires saved requests without a local coordinator record through the same
exact-occurrence settlement store. Execution-run request IDs keep the run/controller
namespace, and the Session's execution-run handler leaves every other persisted request
alone. Opaque response claims remain owned by their claimant.

Lifecycle cancellation uses the Session's existing durable mutation journal.
Runtime-captured settlements retain their order through credential reads, sealing and
journal admission. Capturing a cancellation releases the Agent-state lock before disk
admission, leaving ordinary acknowledged writes usable.
Failed automatic-history writes also reserve retention under that lock and await its
admission after releasing it; close still drains the complete retention attempt.
The journal never replays an unapplied UI or provider approval.
Cancellation rejects local waiters even if admission fails, retaining the detached
occurrence for a retirement retry and reporting the failure. Single-request
lifecycle cancellation invalidates in-flight UI decisions while retirement is
pending. The coordinator keeps the detached occurrence available for a later retirement
attempt. Asynchronous reset cleanup retires only the routing entries it captured,
and does not clear a subsequent turn's requests or cached decisions. Automatic history
first uses the normal
acknowledged Agent-state write; if that fails, the same journal retains its exact
completion delta. Existing `{ t: 'encrypted', c }` entries retain the canonical
account machine encryption context, including plaintext sessions with genuine keys.
For token-only credentials, new entries instead use
`{ t: 'installation_encrypted_v1', c }`: the existing private installation identity
supplies a local encryption key without creating Account key material or another
secret file. The key is `deriveKey` over the validated identity's base64url-decoded
64-byte private key, with usage `Happier Session Mutation` and path
`['request-settlement-v1', serverId, accountId, sessionId]`. Server and identity-file
scope are captured with the client; Account identity is the trimmed JWT subject.
The ciphertext uses the existing AES-256-GCM data-key bundle and standard base64.
Same-Account token refreshes retain access; credentials for another Account fail
closed. Recovery reads the original installation identity and never creates a new
one when it is missing. Missing or replacement identity material leaves ciphertext
queued and reports failure; restore the original identity to recover those entries.
The journal retries through the
existing current-version Agent-state updater. It preserves unrelated requests,
replacement occurrences, response claims, and already committed automatic outcomes.
Once a request is absent, replay preserves its committed terminal outcome even
when a later cancellation was captured from a stale snapshot.
An authenticated, decrypted settlement that fails schema validation is quarantined
in the existing dead-letter file, preserving its encrypted bytes and allowing later
mutations to proceed. Missing credentials or an undecryptable payload remain
retryable so restoring the correct credentials can recover the entry. Both failures
are reported in the normal file log without request contents.
Envelope markers are parsed explicitly. An older reader that does not recognize
the marker uses its existing journal quarantine path rather than another key.
Released CLI v0.2.15 does not recognize this private mutation kind; its existing
unknown-kind quarantine preserves the complete encrypted row. Returning to the
current runtime re-admits either recognized envelope through the existing recovery
owner. This adds no server wire field or background recovery process.
Coordinator-owned requests settle through their existing
waiter lifecycle, while state-only requests use the same durable request store.
Automatic history can replay only while its request remains absent, including on
the first write after a version conflict.

In development source, journal and dead-letter reads treat only a missing file
(`ENOENT`) as absent. Other filesystem failures reject journal startup and admission
without replacing unread data. Startup failures include the filesystem error code
in the normal file log. Once filesystem access is restored, reconstructing the
runtime retries the original journal. Readable malformed queue data still follows
the existing quarantine path.

This is runtime-owned recovery: reconstructing an ApiSessionClient for the same
session resumes admitted settlements after a process restart. Closing drains local
admission attempts before closing the journal; a failed attempt still rejects to
its caller without interrupting client cleanup. A permanently offline runtime can
leave an admitted entry pending until that session resumes. This change does not
add unattended daemon takeover. Failed automatic writes report
`session_permission_completion_deferred` after durable admission, and admission
failure reports `session_permission_completion_retention_failed` in the normal
file log. Neither record contains request contents.

Terminal Agent-state update failures report `session_agent_state_update_failed` in the
normal file log, including when a best-effort caller absorbs the error. This
record contains operation context only; it excludes request contents and server
error payloads. It does not distinguish transport from local preparation failures
and does not imply a replay guarantee.

## Background runs

A background run is an agent at work without a terminal: a model review, the first map of a project and its updates, a
commit message, `piggercode session run start`. What they share is in `src/agent/executionRuns/`, what each agent needs
in `src/backends/<agent>/executionRuns/`.

### Account and program of a run

A run can use another account than the session that starts it. `createExecutionRunBackend` makes its environment: this
process's, without the variables of the session's account, and with those of the run's. That is the agent's whole
environment, and its program is looked for in it as well. Nothing further down lays this process's environment under it
again, which would bring back the session's login or address. A Codex run also loses the variables by which Codex knows the
thread it was started from.

- An Antigravity run on a login of its own gets a short list of allowed variables. `PIGGERCODE_AGY_PATH` is not among them,
  so its program is looked for in this process's environment.
- `PATH` is the user's. PiggerCode puts nothing before it, and nothing from the folder that the run works in.
- One-off tasks inside a session (a commit message) have no account of their own and use the session's.

### Runs that only look

A run with the permission mode `read_only`, `plan` or `no_tools` (their other spellings are in
`policy/permissionModeForExecutionRunPolicy.ts`) changes nothing. What the user allows an agent in their own sessions does
not count in it; what they forbid does. Nobody is asked: what a run may not do is refused, and it goes on. An agent that
cannot be held to this does not start. (Checked with Claude Code 2.1.358, Codex 0.180.0, agy 1.6.4 and git 2.39.5 on Linux.)

- **Claude Code** gets a fixed list of tools (`--tools`): reading, searching, skills, the web and commands. It has no
  editing tools, no tools of MCP servers and no subagents. Rules make it ask PiggerCode about every command, also one that
  the user always allows or that would run in Claude's own sandbox. They are given twice, as `--settings` and as
  `--managed-settings`, because no plugin of the user's can answer a question that comes from the second. PiggerCode lets
  through only the git commands that show something (`policy/readOnlyGitCommand.ts`), each in a form in which git writes
  nothing: `git status` and `git diff` as typed update the index, and in a partial clone they fetch.
- **Codex** runs over `codex app-server` alone, whatever `PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT` or the account's Codex
  setting says, because these limits do not exist over ACP and MCP. Each thread, new or reopened, gets a permission profile
  (`appServer/readOnlyThread.ts`): commands run in Codex's read-only sandbox, without network, and cannot read Codex's
  login file. That last rule also keeps the commands a user always allows (`rules/*.rules`) inside the sandbox. What the
  user's own default profile, or one it extends, denies under `filesystem` is taken over (`readForbiddenFiles`). The
  profile has a new name each time, because Codex mixes profiles of the same name, and the run goes on only when Codex
  names it in its answer. MCP servers are switched off by name (`config/read`), apps and plugins as a whole. Codex does
  not say what an administrator denies in `permissions.filesystem.deny_read`; its own tools go by that, the search below
  does not.
- **Antigravity** goes by what the user allows when it runs over ACP, and starts the hooks and MCP servers of its
  workspace without a question. So each start has a folder of its own beside the run's working folder, deleted when the run
  ends (`agyReadOnlyStart.ts`), with
  - settings made from the user's: sandbox on, only the project may be read. The user's `deny` rules stay, and their `ask`
    rules become `deny`, from all three places where agy looks for them (its settings, `~/.gemini/config/config.json` and
    the default project in `~/.gemini/config/projects/`). agy takes a relative `read_file(…)` rule from its workspace, so
    it is also written out for the project and its checkout. Wildcards and `~` have no effect in agy's file rules;
  - a shared folder (`--gemini-dir`) with the user's rule texts and skills, but none of their hooks, MCP servers, plugins
    and permissions. `--app-data-dir` leaves the login and the conversations where they are, and an empty
    `config/.migrated` keeps agy from taking over the hooks and MCP servers of its older versions;
  - an agent definition that has only `read_file`, `run_command` and `search_web`.

  The project is not in agy's workspace; the first prompt says where it is. Once agy has opened the session, PiggerCode
  checks that agy uses these folders and sets its default mode, or the run ends before that prompt.

`no_tools` takes away the rest: Claude Code gets an empty list of tools; Codex gets no execution environment
(`environments: []` in every turn), no web search and no goals, and keeps functions of its own that read and run nothing
(the time, a question to the user, a subagent with the same limits). Antigravity always has tools, so it refuses, and
cannot write commit messages.

In a [shared folder](#shared-folders) an agent's own search or git takes minutes. Claude Code and Antigravity have no
commands there, Codex is told not to, and none of them can use `ssh`. A run that has tools there gets PiggerCode's search
(`agent/executionRuns/sharedFolderSearch/`) instead: the tools `search_text` and `find_files` of an MCP server that
exists for this run alone, on 127.0.0.1 under a secret path, and ends with it. The folder's own computer
[does the search](#shared-folders).

- It covers the project: the checkout the run's folder lies in, or that folder.
- It leaves out what the user forbids the agent to read, by the agent's own reading of its rules (recorded with each
  program and pinned by tests): `permissions.deny` in Claude Code's settings, asked of the running program at each search
  (`claudeReadingLimits.ts`), Codex's profile (`forbiddenByCodexProfile.ts`), agy's rules (`forbiddenByAgyRules.ts`).
  Where Claude Code may read nothing outside its working directories (`blockReadsOutsideWorkingDirectories`), the search
  stays in the run's folder. When nobody can tell what is forbidden, nothing is searched. Only such rules count: a hook of
  the user's that stops `Read` is a program, and the search does not ask it.
- The three agents get the server their own way: Claude Code through a file only the user can read (`--mcp-config`, with
  `--strict-mcp-config`), and its rules then ask PiggerCode about every tool of an MCP server instead of having none;
  Codex in the settings of the thread; agy over ACP, with two rules that allow the tools. PiggerCode approves these two
  tools by their exact names, only in a run that was offered them, and no other tool of an MCP server.
- The search needs the other computer: awake, with an equally new PiggerCode and its Remote commands on. Otherwise the
  agent is told why, and reads the files that the task names, and what those import.

What all this means for a run:

- In a shared folder there is no git.
- Antigravity also has no commands on a Linux without user namespaces, and it has no tool of its own that lists or
  searches.
- What the user has set up to run by itself still runs as in a session: hooks and plugins of Claude Code, hooks of Codex,
  filter programs of git (such as Git LFS). With Claude Code's own sandbox switched on, Claude Code leaves two empty files
  in the project's `.git` when it starts, as it does in a session. Antigravity's runs load none of the user's hooks.
- A `Read` rule of the user's for Claude Code does not cover what git shows of a file; that too is as in a session.

### Folders nobody has trusted yet

In a terminal every agent asks before it runs what a folder brings along (hooks, key helpers, MCP servers) and before it
follows the folder's own settings, which could also send the login elsewhere. Without a terminal Claude Code asks nobody
and does all that. So a background run, and the look-up of commands for the new-session page, let in what belongs to the
folder only when the user has said in a session of any agent on this computer that they trust it
(`agent/permissions/isFolderTrusted.ts`). Otherwise Claude Code starts with `--setting-sources user`.

- One yes is enough, because the question is about what the folder holds, whoever asks it. Which folders a yes covers is
  each agent's own rule: in Claude Code the folder, all that lies in it, and the linked worktrees of a repository; in Codex
  the folder, its Git checkout or its repository, where an answer about the folder itself goes first; in Antigravity
  exactly that folder. Only the real path counts, not a link to it.
- PiggerCode reads the answers in the agents' own files (`claudeFolderTrust.ts`, also in the folders of accounts,
  `codexFolderTrust.ts`, `agyFolderTrust.ts`) and keeps none itself.
- In a folder that is not trusted a run does not know the project's `CLAUDE.md`, skills and commands, and `/` on the
  new-session page lists only the user's own commands. Opening a session there and answering the question changes that.
- Codex's app server runs nothing of a folder that Codex does not trust, and Antigravity's runs never load anything of
  the project, so neither needs this.

## Terminal status panel and shared-folder terminal execution

`apps/cli/src/terminal/statusline` owns the built-in terminal status panel for Claude Code, Codex, and Antigravity CLI (`agy`).

- `cliStatuslineEntrypoint.ts` is packaged as a standalone runtime entrypoint (`dist/terminal/statusline/cliStatuslineEntrypoint.mjs`). For managed CLI installs, `resolveCliStatuslineProcessSpec` points at a version-independent, junction-free ESM launcher (`<installRoot>/statusline.mjs`, owned by `@piggercode/cli-common/firstPartyRuntime`) invoked directly by the managed Node binary (`tools/js-runtime/current/runtime/bin/node` or `current\runtime\node.exe`), reading `<installRoot>/current.version` per invocation so long-lived terminal sessions and user configurations survive CLI upgrades and version pruning (with `resolveActiveCliPayloadVersionIds` also protecting versions still referenced by live local processes or unmigrated configs during `pruneRetainedVersions`). Development checkouts fall back to `resolveNodeBackedMcpServerCommand` without spawning system `node` or package managers.
- Claude Code and Antigravity CLI terminal launches inject `statusLine` through their session `--settings` flag (`claudeNativeTerminalLaunch.ts` and `agyNativeTerminal.ts`). For Antigravity CLI (`agy`) sessions on shared/network mounts (`isSharedOrNetworkMount`), `agyLaunchEnv` and `wrapAgyLaunchInLoginNamespace` clear `PWD`/`OLDPWD` (leaving `PATH` untouched) so `/bin/sh` does not `stat` a stalled FUSE mount before executing `statusLine` or `title` commands, while `AGY_STATE_TITLE_SETTING` runs from `/` with `PATH=/usr/bin:/bin` and PID-scoped `.$$.tmp` atomic writes. (Claude Code 2.1.x performs an internal `realpath`/`stat` on its workspace `cwd` inside its own hook runner before spawning `statusLine`.) On POSIX, statusline process entrypoints (`<installRoot>/statusline.mjs`, direct `cliStatuslineEntrypoint`, and `piggercode statusline <provider>`) expand `~`-prefixed and rebase relative config/home/cache paths against initial `cwd` before `chdir('/')` to release any shared-mount working directory. Foreground statusline invocations render non-blockingly from stdin plus a host-local cached snapshot (`panel-snapshot-<provider>-<hash>.json`), failing open (`exit 0`, recording `statusline-last-error.json`) on missing payloads for `claude`/`agy` while failing fast (`exit 1`) for `codex` stdio MCP, skipping shared/network mounts in `gitInfo.ts` before touching `cwd`, and delegating bounded incremental transcript spend scans (`transcriptSpend.ts`, covering both `~/.gemini/antigravity-cli/brain` and `~/.gemini/antigravity/brain`, and reading each root once by its real path, so a connected-account home whose `projects` or `sessions` directory links to the shared transcripts is not counted twice) and local repository checks to a lockfile-deduplicated detached `__refresh-panel-snapshot` worker running in `tmpdir()`.
- Claude Code sends a payload without usage after `--resume`, and after a compaction until the next request (`current_usage`, `prompt_cache` or its `recache_tokens_if_cold` null; observed on Claude Code 2.1.337). For that payload the foreground Claude render reads the session transcript itself (`claudeTranscriptCache.ts`, not on shared/network mounts): backwards in chunks (`transcriptLines.ts`) to the last main-chain request and the most recent cache write, whose single TTL bucket gives the cache TTL, and, when a `compact_boundary` follows that request, forwards to the session's first request. The Context row then shows the bar as `n/a`, the context size (after a compaction `≈` the boundary's `postTokens` plus the first request), the cache countdown (last request + TTL) or `compacted`, and `rebuild ≈$…` priced as cache writes of that TTL; without a single-TTL write it shows the size only.
- Amounts and quota rows are Anthropic's: a conversation whose model name does not say `claude` (an account of a third-party service) shows neither, and its turns do not count toward the Claude spend (`isClaudeModelName` in `pricing.ts`).
- Codex terminal launches keep native sessions free of statusline `-c` overrides by registering `piggercode_statusline` in `$CODEX_HOME/config.toml` (`ensureCodexStatuslineConfigToml`), while connected-account Codex sessions pass the equivalent `-c` overrides (`planCodexNativeTerminalLaunch`; their config.toml holds the same server switched off, see "Terminal sessions"). `codexMcpServer.ts` serves Codex's single-row `ui://piggercode/statusline` UI tree over stdio MCP.
- `piggercode statusline setup` configures local `~/.claude/settings.json`, `~/.codex/config.toml`, and `~/.gemini/antigravity-cli/settings.json` to use the upgrade-safe launcher outside PiggerCode sessions (preserving user fields such as `padding` and `refreshInterval`), while `piggercode statusline repair` and daemon startup (`reconcileManagedStatuslineOnDaemonStart`) idempotently migrate legacy version-pinned PiggerCode statusline entries in place (preserving symlinks, JSONC comments, and TOML comments).
- Terminal RPC attachment (`rpcHandlers.terminal.ts`) resolves `session_attach` directly in `tmpdir()` without probing or `realpath`-resolving workspace or shared-folder paths, guards `workspace_shell` and `happier_cli` paths with `checkSharedFolderPath`, bounds non-interactive `tmux` attach setup commands (`tmuxAttach.ts`), runs every `tmux` client from `/` with `PWD` stripped (`prepareTmuxClientProcess` across `TmuxUtilities.ts`, `tmuxAttach.ts`, and `probeAgyAccountUsage.ts`) so stalled `fuse.sshfs` mounts cannot block `tmux` clients or the single-threaded `tmux` server, silences `Logger` console output while a native-terminal child owns the TTY (`Logger.holdConsole` + `Logger.warnFile`), and escalates `SIGTERM` to `SIGKILL` after a grace window during CLI replacement/termination (`runNativeTerminalSession.ts`).
- On servers with accepted shared-folder computers, `resolveTerminalSharedFoldersPrompt` (`sharedFoldersPromptBlocks.ts`) instructs native terminal sessions to run repository searches, git commands, builds, and tests over `ssh <computer>` (`shellServe.ts` / `shellLink.ts`) rather than scanning `fuse.sshfs` mounts locally: passed via `--append-system-prompt` for Claude Code, `-c developer_instructions=...` for Codex, and `~/.gemini/config/rules/piggercode-shared-folders.md` (`trigger: always_on`) synced in `agyNativeTerminal.ts` for Antigravity CLI.

### Session audit discussion coordinator (development)

In development source, native terminal sessions (`claude`, `codex`, and `agy`) host a
session-scoped adversarial audit discussion coordinator (`apps/cli/src/agent/auditDiscussion/AuditDiscussionService.ts`)
above the replaceable provider child process in `runNativeTerminalSession.ts`:

- **Single ledger writer, ON/OFF session mode with autonomous model convergence, and self-healing.** `AuditDiscussionService` persists
  `AuditDiscussionLedgerV1` at `<activeServerDir>/sessions/<sessionId>/audit-ledger.json`
  and projects compact `auditDiscussionModeV1` (`'off' | 'on'`, preserving compatibility with `'standard' | 'high'`) and `auditDiscussionSummaryV1` onto session
  metadata. When enabled (`mode !== 'off'`), the primary agent classifies non-trivial bug root-cause diagnosis, planning, and coding work into `tier: "standard"` (1 auditor slot, up to 2 rounds) or `tier: "high"` (up to 2 auditor slots configured in `auditDiscussionSettingsV1.slotsByTier`, up to 3 rounds) on `audit_start` (`brief.kind = 'proposal' | 'diff'`). If Round `maxRounds` finishes with contested or delta-anchored `blocker`/`major` points, `AuditDiscussionService` returns `awaiting_primary` for one final primary reconciliation `audit_reply`: revising all remaining points settles to `converged`, whereas retaining any `defend` stance against an auditor's final `contest` settles to `incomplete` with `disputedPointIds` (no fake consensus, and no decision UI). Only a settled (`converged`/`incomplete`) snapshot projects `disputedPointIds` (unresolved `blocker`/`major` points whose latest primary reply is a `defend` with no later auditor `contest`) and `questionsForUser` (`ask_user` replies, except points the user already decided under CLI <= 0.3.67); an `aborted` one projects neither. Both rules live in the protocol package (`collectDisputedActionablePointIds`, `collectQuestionsForUser`), because the app reads a ledger by the same ones. What the primary then does is one shared text, `AUDIT_SETTLED_DISCUSSION_RULES` in `auditPrompts.ts`, used by the per-turn prompt and Codex's developer instructions: carry out a converged plan; say plainly which concerns an unfinished audit left unverified, then continue; and when either list is non-empty, explain the choices to the user in plain language with a recommendation, end the turn, and continue as the user decides. Reopening a session atomically converts any leftover non-terminal (`running`, `awaiting_primary`, or legacy `awaiting_user`) ledger into `incomplete`, and `nativeTerminalActivityReporter`'s `onTurnFinished` hook notifies `noteUserTurn()` in-process so a subsequent turn's `audit_start` lazily archives any interrupted prior-turn discussion as `aborted` while preserving same-turn duplicate-start protection. A decision made in the panel of CLI 0.3.67 or earlier (`finalDirective`, written by the removed `session.audit.decide`) that the primary has not confirmed survives reopening: the per-turn prompt carries it and `audit_start` returns `unacked_directive_pending` until `audit_ack` confirms that `directiveRevision`.
- **Epoch-fenced local MCP/CLI bridge, mid-session toggle hooks, and zero global config writes.** `startSessionAuditLocalServer`
  binds `127.0.0.1` and issues a fresh `/mcp/<childEpoch>/<secretToken>` endpoint per
  spawned terminal child (`audit_start`, `audit_wait` up to 45 s, `audit_reply`,
  read-only `audit_status`, and `audit_ack` for the legacy directive above, mirrored by stateless `piggercode session audit <op> --json`).
  In-place account switches rotate `childEpoch` so retired subprocess requests receive HTTP `403`.
  Session guidance is injected solely via ephemeral per-session flags/directories
  (`claude --mcp-config` + `--settings` `UserPromptSubmit` managed-JS hook via `materializeAuditPromptHook.ts` that re-injects compaction-safely while ON and emits `[PIGGERCODE_AUDIT_MODE=off]` once when toggled OFF, `agy --add-dir=<sessionDir>` with trajectory-persistent delta `PreInvocation` JSON `injectSteps` hook in `.agents/hooks.json`, and `codex -c mcp_servers.piggercode=...`
  with auto-approved `audit_*` tools plus turn-scoped `disabled` `-c developer_instructions`), never mutating
  `~/.gemini` or `~/.codex/config.toml` and never injecting synthetic `tmux send-keys`. The hook commands are POSIX
  shell commands (this fork supports Linux and macOS only). What the Claude and agy hooks last delivered lives in one
  host-owned file (`launchWiring.promptHookStateFilePath`) that survives account switches; a host bound to a session
  whose metadata already records an audit mode starts it at `on`, so a reopened conversation still gets the OFF notice.
- **Read-only rounds and lease release.** Each audit round runs
  through `createExecutionRunBackend` + `runEphemeralExecutionRunTextPrompt` +
  `prepareExecutionRunConnectedServices` with `permissionMode: 'read-only'` ([Runs that only look](#runs-that-only-look)),
  using `getAgentModelConfig(agentId).staticModels` as cold model fallback when dynamic discovery is absent, and ignoring
  the `'default'` sentinel in `agy` execution runs. Each round replays
  the full current ledger and latest primary delta, tearing down subprocess trees
  and releasing connected-service leases in `finally` so `awaiting_primary`
  holds zero child processes or account locks. Auditors are routed by model vendor (`resolveAuditModelVendor` in
  `auditModelRouting.ts`): the primary's vendor comes from its agent and launch model (an agy session started on a
  `claude-*` model is Anthropic; without a model it counts as Gemini, as `resolveAgyModelGroup` assumes), and each
  vendor's own agent (Claude, Codex, agy) audits only as the last resort. A slot set to the primary vendor's agent
  waits like an Auto slot. agy, which also runs Claude and GPT-OSS models, audits for another vendor only on a concrete
  model id from `agy models` (expanded back from the picker cards, Gemini first) that is not the primary's vendor —
  never on its unchecked default; with no such model it is unavailable. For a Gemini primary it is a third other-vendor
  auditor on such a model, tried before any Gemini stand-in. Its logins are judged by the limits of the model the audit
  would run (`resolveAgyRelevantMeterIds`).
  A high-tier round with two auditor slots runs both other vendors' auditors in parallel; when only one of them
  answers, it audits that round alone (the other slot's reason goes into the round's `failureNotes`, and the next round
  tries it again). An isolated adversarial model of the primary's own vendor stands in only when no other vendor's
  auditor could run: after both high-tier slots, or at the end of a single slot's cascade (whose skipped auditors'
  reasons also land in `failureNotes`). That fallback checks the actual leased account's remaining quota before spawning and skips
  any candidate account whose known remaining quota is `< 15%` (`outcome: 'unavailable'`) without blocking for user confirmation.
- **What is written for the user.** `brief.goal` and `brief.summary` are the primary's instructions to the auditors, so the
  app shows them only when asked. The user reads `brief.title`, a short topic (optional: released ledgers have none, and
  then the app names the kind of review), and each auditor's `conclusion`, the `summary` of its answer. A conclusion is
  stored with the participant in the round it was given in, only when that answer could be read; a slot may go to another
  agent in the next round, so readers take both from the same round (`collectAuditSlotConclusions`). How the primary fills
  in the brief is one text, `AUDIT_BRIEF_WRITING_RULES`, for the per-turn prompt and Codex's developer instructions.
- **Where the app shows it.** The discussion is one of the two parts of a session's Review page
  (`apps/ui/sources/components/sessions/reviews/SessionReviewDetailsView.tsx`), beside the changed files. The app calls it
  模型审阅 / Model review, and an auditor 审阅模型 / reviewer. The session's bar keeps the switch, and says what a discussion
  is at while one runs or waits; pressing that opens this part. What the page says about a ledger is decided in
  `apps/ui/sources/components/sessions/auditDiscussion/sessionAuditPresentation.ts`: a settled ledger that still projects
  `disputedPointIds` or `questionsForUser` reads 由你决定 / Your decision, also when its status is `converged`. The metadata
  summary does not carry that, so while the ledger cannot be read a settled discussion only reads 审阅已结束 / Review ended.
  Blocker and major points are 意见 / issues with an outcome, minor ones 建议 / suggestions without. The page decides nothing
  itself.

## Implementation references
- CLI entry: `apps/cli/src/index.ts`
- Daemon: `apps/cli/src/daemon`
- Control server/client: `apps/cli/src/daemon/controlServer.ts`, `apps/cli/src/daemon/controlClient.ts`
- Desktop setup executor: `apps/bootstrap/src/systemTasks/kinds/setupThisComputer.ts`
- Desktop setup prompt contract: `packages/protocol/src/systemTasks/setupThisComputerTaskContract.ts`
- Managed-CLI provenance: `apps/bootstrap/src/systemTasks/localFirstPartyCommand.ts`, `apps/bootstrap/src/systemTasks/happierCli.ts`
- Automatic pairing approval: `apps/ui/sources/auth/terminal/approveSetupPairingForTarget.ts`
- Runtime convergence: `apps/cli/src/daemon/statusSnapshot.ts`
- API clients: `apps/cli/src/api`
- Persistence: `apps/cli/src/persistence.ts`
- Config: `apps/cli/src/configuration.ts`
