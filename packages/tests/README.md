# `@piggercode/tests`

End-to-end tests of PiggerCode: a real relay with its database, real sockets, the real command line and daemon, and the app in a browser. Only the agents are stand-ins.

This workspace is intentionally **not** under `apps/*` so it can act as a shared test harness for the whole repo.

## What this package is for

This workspace exists to answer one question:

> “If we ship this build, will the real product still work end-to-end?”

So these tests intentionally run **real components** (relay, DB, sockets, command line, daemon, tmux) and assert on:
- real HTTP contracts (`/v1/*`, `/v2/*`)
- real Socket.IO update routing + reconnection behavior
- real message idempotency semantics (ACKs + broadcast rules)
- the life of a daemon and of a session in its terminal
- what a person sees and does in the app

## Shared testkit boundaries

`packages/tests/src/testkit` is the cross-repo shared testing platform for reusable primitives only.

Canonical shared homes:
- env scope / snapshot / restore: `src/testkit/env.ts`
- tempdir / path-bin lifecycle: `src/testkit/fs/*`
- process cleanup / heartbeat / launcher helpers: `src/testkit/process/*`
- timing / wait / poll helpers: `src/testkit/timing/*`
- shared socket event capture: `src/testkit/socketEventCollector.ts` and `src/testkit/socketClient.ts`
- agent stand-ins: `src/testkit/{fakeClaude,fakeCodexAppServer}.ts` with the programs in `src/fixtures`
- accounts of a test, sealed the way the app seals them: `src/testkit/connectedAccounts.ts`
- a daemon that can start sessions: `src/testkit/daemon/claudeDaemon.ts`; for browser tests `src/testkit/uiE2e/authenticateAndStartDaemon.ts`

Out of scope for this package:
- UI-local render/store/router helpers
- CLI-only runtime/provider adapters
- server route/db harnesses

## Commands

Build the command line once before the core and browser tests: `yarn cli:build`.

- Core deterministic e2e: `yarn workspace @piggercode/tests test`
- Core deterministic e2e (fast lane): `yarn workspace @piggercode/tests test:core:fast`
- Core deterministic e2e (slow lane): `yarn workspace @piggercode/tests test:core:slow`
- UI E2E (Playwright, web UI): `yarn workspace @piggercode/tests test:ui:e2e`
- Stress (seeded chaos): `yarn workspace @piggercode/tests test:stress`
- Typecheck: `yarn workspace @piggercode/tests typecheck`

Root aliases exist (e.g. `yarn test:e2e`). What GitHub runs of these, and when, is in `docs/testing.md`.

## Shared platform homes

`packages/tests/src/testkit` is the shared cross-repo testing platform. Keep app-local helpers in their owning app packages; only genuinely shared primitives belong here.

The kit's own tests stand beside their subjects (`src/testkit/**/*.{test,spec}.ts`) and run with the fast lane.

Socket assertion surface:
- `SocketCollector#getEvents()` and `attachSocketEventCollector(...)` both produce the same `CapturedEvent[]` contract (`connect`, `disconnect`, `connect_error`, `update`, `ephemeral`).
- Server-local fake sockets should align to that event shape instead of introducing a parallel assertion format.

## Suites

- `suites/core-e2e/*`: the relay, the command line, the daemon and sessions, without the app (fast + slow split)
- `suites/ui-e2e/*`: the app's web build in a browser, driven with Playwright
- `suites/stress/*`: on demand (repeat + chaos + flake classification)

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
- The specs run on an exported web build, made once and used again until the app's sources or its build settings change (`src/testkit/process/uiWebExport.ts`). `PIGGERCODE_E2E_UI_WEB_MODE=metro` takes a development server instead. `PIGGERCODE_E2E_EXPO_CLEAR=1` clears Expo's cache first.
- Screenshots and page trees of failed specs are in `packages/tests/.project/logs/e2e/ui-playwright/...`, emptied at the next start. The logs of the relay, the daemon and the stand-ins of each spec are in `.project/logs/e2e/*-ui-e2e-*/`.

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

Daemon and sessions (need tmux):
- `suites/core-e2e/daemon.lifecycle.e2e.test.ts`: start, a second start, stop, crash, and what a new daemon takes over.
- `suites/core-e2e/session.terminal.e2e.test.ts`: a session is started, typed into, cleared, restarted and stopped; it keeps to the conversation its terminal shows.
- `suites/core-e2e/daemon.sessionRespawn.e2e.test.ts`: a session whose program died is opened again when that is switched on.
- `suites/core-e2e/session.accountSettings.e2e.test.ts`: a session starts with the account's settings and not with stale ones.
- `suites/core-e2e/connectedServices.subscriptionLogin.*`: sessions with a subscription login, and who renews it.
- `suites/core-e2e/executionRuns.*`: background runs beside a session.
- `suites/core-e2e/session.handoff.*`: a session moves to another computer.
- `suites/core-e2e/session.relayReads.e2e.test.ts`: how often sessions and a new daemon ask the relay.

Permissions lifecycle:
- `suites/core-e2e/permissions.lifecycle.encrypted.test.ts`: encrypted agentState permission requests are published; UI approves via encrypted RPC; offline device reconnect sees `completedRequests` converge correctly.

## Stress suite: what it tests

These are intentionally slower and are run on demand.

- `suites/stress/reconnect.repeat.test.ts`: repeats a multi-device offline/reconnect pattern `PIGGERCODE_E2E_REPEAT` times.
- `suites/stress/reconnect.chaos.test.ts`: seeded chaos runner that injects disconnect patterns and occasionally resends the same `localId` to simulate client retry noise.

Recommended knobs:
- `PIGGERCODE_E2E_REPEAT=...` (repetitions)
- `PIGGERCODE_E2E_SEED=...` (deterministic repro)
- `PIGGERCODE_E2E_FLAKE_RETRY=1` (retry once to classify flaky vs deterministic failure)

## Where else to look

A session is the agent's own CLI in a terminal. How the CLI starts it, and what it passes on, is tested next to the code in
`apps/cli/src/terminal/nativeTerminal` and `apps/cli/src/cli/sessionStart`.
