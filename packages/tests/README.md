# `@piggercode/tests`

Real end-to-end tests for Happier (server-light + real sockets + real DB).

This workspace is intentionally **not** under `apps/*` so it can act as a shared test harness for the whole repo.

## What this package is for

This workspace exists to answer one question:

> “If we ship this build, will the real product still work end-to-end?”

So these tests intentionally run **real components** (server-light, DB, sockets, CLI agents) and assert on:
- real HTTP contracts (`/v1/*`, `/v2/*`)
- real Socket.IO update routing + reconnection behavior
- real message idempotency semantics (ACKs + broadcast rules)
- real permission approval lifecycle (RPC + agentState)
- what the installed agent CLIs really write and draw (opt-in probes, recorded screens)

## Shared testkit boundaries

`packages/tests/src/testkit` is the cross-repo shared testing platform for reusable primitives only.

Canonical shared homes:
- env scope / snapshot / restore: `src/testkit/env.ts`
- tempdir / path-bin lifecycle: `src/testkit/fs/*`
- process cleanup / heartbeat / launcher helpers: `src/testkit/process/*`
- timing / wait / poll helpers: `src/testkit/timing/*`
- shared socket event capture: `src/testkit/socketEventCollector.ts` and `src/testkit/socketClient.ts`
- agent stand-ins and probes: `src/testkit/{fakeClaude,fakeCodexAppServer}.ts`, `src/testkit/providers/**`

Out of scope for this package:
- UI-local render/store/router helpers
- CLI-only runtime/provider adapters
- server route/db harnesses
- stack-native `node --test` helpers

## Commands

- Core deterministic e2e: `yarn workspace @piggercode/tests test`
- Core deterministic e2e (fast lane): `yarn workspace @piggercode/tests test:core:fast`
- Core deterministic e2e (slow lane): `yarn workspace @piggercode/tests test:core:slow`
- UI E2E (Playwright, web UI): `yarn workspace @piggercode/tests test:ui:e2e`
- WSREPL Lima matrix (macOS/Linux host opt-in): `yarn workspace @piggercode/tests test:ui:e2e:wsrepl:lima -- happier-wsrepl-qa`
- Stress (seeded chaos): `yarn workspace @piggercode/tests test:stress`
- Kit tests, recorded agent screens, and opt-in probes of the installed Claude CLI: `yarn workspace @piggercode/tests test:providers`
- Typecheck: `yarn workspace @piggercode/tests typecheck`

Root aliases may exist (e.g. `yarn test:e2e`), but the workspace commands above are the source of truth.

## Shared platform homes

`packages/tests/src/testkit` is the shared cross-repo testing platform. Keep app-local helpers in their owning app packages; only genuinely shared primitives belong here.

- Env overrides/snapshots: `src/testkit/env.ts`
- Temp dirs and PATH-bin helpers: `src/testkit/fs/tempDir.ts`, `src/testkit/fs/tempPathBin.ts`
- Tempdir/path-bin bridge wrappers: `src/testkit/fs/withTempDir.ts`, `src/testkit/fs/withTempPathBin.ts`
- Process cleanup / heartbeat / launcher convergence: `src/testkit/process/*`, `scripts/run-vitest-with-heartbeat.mjs`, `scripts/run-playwright-with-heartbeat.mjs`
- Shared socket event capture: `src/testkit/socketEventCollector.ts`

FS canonical surface note:
- Prefer the handle-based APIs from `tempDir.ts` and `tempPathBin.ts` for new shared callsites.
- `withTempDir.ts` and `withTempPathBin.ts` remain compatibility bridges for older callback signatures during migration.

Socket assertion surface:
- `SocketCollector#getEvents()` and `attachSocketEventCollector(...)` both produce the same `CapturedEvent[]` contract (`connect`, `disconnect`, `connect_error`, `update`, `ephemeral`).
- Server-local fake sockets should align to that event shape instead of introducing a parallel assertion format.

## Suites

- `suites/core-e2e/*`: release-gate candidates (fast + slow split)
- `suites/ui-e2e/*`: Playwright-driven browser E2E against Expo web (covers critical UI flows like auth + terminal connect)
- `suites/stress/*`: nightly/on-demand (repeat + chaos + flake classification)
- `suites/providers/*`: tests of this kit, recorded agent screens, and opt-in probes of the installed Claude CLI (slow, use the account's quota)

Core E2E split convention:
- `*.slow.e2e.test.ts` -> slow lane (`test:core:slow`)
- other `*.test.ts` in `suites/core-e2e` -> fast lane (`test:core:fast`)

## Artifacts & debugging

Every test case gets its own directory under `.project/logs/e2e/...` (see `src/testkit/runDir.ts`).

Common artifacts:
- `manifest.json`: per-test metadata (ports, baseUrl, session ids, env used)
- `*.events.json`: socket event timelines
- `transcript.json`: HTTP message transcript snapshots
- `server.*.log`, `cli.*.log`: stdout/stderr captures for spawned processes (when applicable)

Artifacts are written on failure by default. You can force keeping artifacts even on success:

- `PIGGERCODE_E2E_SAVE_ARTIFACTS=1 yarn workspace @piggercode/tests test`

UI E2E (Playwright) notes:
- Expo web is started via `expo start --web`; if you suspect stale Metro transforms, you can opt into cache clearing with `PIGGERCODE_E2E_EXPO_CLEAR=1` (default is off because `--clear` can occasionally crash Metro).
- UI E2E artifacts live under `.project/logs/e2e/ui-playwright/...` and include screenshots + videos on failure.
- WSREPL Lima matrix artifacts live under `apps/stack/output/wsrepl-lima-matrix/...`; the lane entrypoint, raw harness, and Lima bootstrap helper now live in `packages/tests` (`packages/tests/scripts/run-wsrepl-lima-matrix.mjs`, `packages/tests/scripts/wsrepl-lima-matrix.sh`, `packages/tests/scripts/lima-vm.sh`). The stack copies are compatibility shims only and are excluded from the published stack package.
- Harness self-tests run via `yarn workspace @piggercode/tests test:ui:e2e:wsrepl:lima:self`. Their environment and fake guest shell are owned by the stack testkit’s `apps/stack/scripts/testkit/core/lima_guest_harness.mjs`: fixtures explicitly supply stack/provider settings and run guest scripts without loading host login profiles. Keep fake `limactl shell` execution on that boundary; executing guest login shells directly on the host can reach the real CLI and restart a live daemon.

## Core e2e suite: what each test ensures

These tests always boot a real local server (local files backend) and use real sockets/HTTP.

By default, core e2e runs against embedded Postgres via `pglite`, but you can opt into other providers:

- `PIGGERCODE_E2E_DB_PROVIDER=pglite yarn workspace @piggercode/tests test`
- `PIGGERCODE_E2E_DB_PROVIDER=sqlite yarn workspace @piggercode/tests test`

Extended (requires an external DB URL):

- `PIGGERCODE_E2E_DB_PROVIDER=postgres DATABASE_URL='postgresql://...' yarn workspace @piggercode/tests test`
- `PIGGERCODE_E2E_DB_PROVIDER=mysql DATABASE_URL='mysql://...' yarn workspace @piggercode/tests test`

Local convenience (auto-provision Docker DB):

- `yarn test:e2e:core:postgres:docker`
- `yarn test:e2e:core:mysql:docker`
- `yarn test:extended-db:docker` (Postgres + MySQL, includes db contract suite)

Core e2e across *all* supported DBs (embedded + docker):

- `yarn test:e2e:core:all-db`

Shortcuts:

- `yarn test:e2e:core:embedded` (pglite + sqlite)
- `yarn test:e2e:core:docker` (postgres + mysql)

Reconnect + catch-up:
- `suites/core-e2e/reconnect.multiDevice.test.ts`: device B goes offline; messages arrive while offline; on reconnect, HTTP transcript includes all messages; no duplicate `localId`s.
- `suites/core-e2e/reconnect.multiDevice.agentMessages.test.ts`: agent (session-scoped socket) writes while UI device B is offline; on reconnect, `/v2/changes` hints + `/v1/sessions/:id/messages?afterSeq=` catch device B up to the agent messages.
- `suites/core-e2e/reconnect.midstreamStorm.test.ts`: message “storm” while device B is disconnected; on reconnect transcript converges to expected seq head; no duplicate `localId`s.
- `suites/core-e2e/changes.catchupHints.test.ts`: `/v2/changes` includes a session hint (`lastMessageSeq`) that reliably signals missing transcript data for offline devices.
- `suites/core-e2e/sessions.list.catchup.test.ts`: sessions list catch-up via `/v2/changes` + `/v2/sessions` pagination (ensures “new session appears” after reconnect).

Messages (socket + HTTP) contract/idempotency:
- `suites/core-e2e/messages.socketAck.schema.test.ts`: socket `message` ACK matches the shared schema (`@piggercode/protocol/updates`).
- `suites/core-e2e/messages.socketAck.didWrite.test.ts`: ACK includes `didWrite=true` on first commit and `didWrite=false` on idempotent duplicates.
- `suites/core-e2e/messages.socketIdempotency.noRebroadcast.test.ts`: re-sending the same `localId` returns an ACK but must **not** broadcast a second `new-message` update.
- `suites/core-e2e/messages.socket.echoToSender.test.ts`: sender socket is skipped by default, but receives updates when `echoToSender=true`.
- `suites/core-e2e/messages.http.v2messages.emitsSocketUpdates.test.ts`: POST `/v2/sessions/:id/messages` persists and broadcasts to connected sockets.
- `suites/core-e2e/messages.http.v2messages.idempotencyKey.test.ts`: `Idempotency-Key` is treated as `localId` and duplicates do not rebroadcast.

Permissions lifecycle:
- `suites/core-e2e/permissions.lifecycle.encrypted.test.ts`: encrypted agentState permission requests are published; UI approves via encrypted RPC; offline device reconnect sees `completedRequests` converge correctly.

## Stress suite: what it tests

These are intentionally slower and are meant for nightly/on-demand runs.

- `suites/stress/reconnect.repeat.test.ts`: repeats a multi-device offline/reconnect pattern `PIGGERCODE_E2E_REPEAT` times.
- `suites/stress/reconnect.chaos.test.ts`: seeded chaos runner that injects disconnect patterns and occasionally resends the same `localId` to simulate client retry noise.

Recommended knobs:
- `PIGGERCODE_E2E_REPEAT=...` (repetitions)
- `PIGGERCODE_E2E_SEED=...` (deterministic repro)
- `PIGGERCODE_E2E_FLAKE_RETRY=1` (retry once to classify flaky vs deterministic failure)

## Providers suite

`yarn workspace @piggercode/tests test:providers` runs three kinds of tests:

- **Kit tests** (`spawnProcess.*`, `processTree`, `runDir.*`, `cliAuth.*`, `socketClient.*`, …): the shared test kit itself.
- **Recorded screens** (`claude.unifiedTui.screenFixtures.test.ts`): screens captured from real Claude versions
  (`src/testkit/providers/claude/screenFixtures/<version>/<host>/<screen>.txt`) go through the parser that
  terminal sessions use, `apps/cli/src/backends/claude/unifiedTerminal/tuiControls/screenState.ts`. After an update of
  Claude that changes a screen, capture it into the folder of that version and add its expected flags to the test.
- **Probes of the real Claude CLI** (`*.realProbe.test.ts`): they start the `claude` installed on this machine directly,
  without PiggerCode, and check what it writes for agent teams and subagents. They are skipped unless they are switched on,
  and they use the quota of the signed-in account:

```bash
PIGGERCODE_TEST_REAL_CLAUDE=1 PIGGERCODE_TEST_REAL_CLAUDE_FULL=1 yarn workspace @piggercode/tests test:providers claude.agentTeams.subagentJsonl.realProbe.test.ts
```

A session is the agent's own CLI in a terminal. How the CLI starts it, and what it passes on, is tested next to the code in
`apps/cli/src/terminal/nativeTerminal` and `apps/cli/src/cli/sessionStart`.
