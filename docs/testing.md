# Testing

Which command runs which tests, what GitHub checks, and where a test belongs. How to work with tests is in the repo skill `.agents/skills/happier-testing`.

## Commands

| Command | Runs |
| --- | --- |
| `yarn test` | Unit tests of the app, the command line, the relay, the shared packages and the desktop setup helper, the tests of the repository's scripts, and the rules for test files |
| `yarn test:integration` | Integration tests of the app, the command line and the relay: real processes, sockets, files and databases |
| `yarn test:shared-packages:local` | From `yarn test`: the shared packages and the desktop setup helper |
| `yarn test:scripts`, `yarn test:policy` | From `yarn test`: the repository's scripts; the rules for test files (`scripts/testing/lib/testPolicyRules.ts`) |
| `yarn test:import-cycles` | The command line's guard against import cycles, also part of its unit tests |
| `yarn test:cli:slow` | The command line's slow tests |
| `yarn test:e2e:core:fast`, `yarn test:e2e:core:slow` | End-to-end tests with a real relay, real sockets, the command line and its daemon, and stand-ins for the agents; see `packages/tests/README.md` |
| `yarn test:e2e:ui` | The app's web build in a browser, with a real relay and daemon |
| `yarn typecheck` | The types of every workspace; `release-runtime` is checked by its build |

Use the smallest relevant subset during RED/GREEN loops. Before handoff, run the touched package typecheck/build-enforcing lane and at least one broader relevant lane when shared contracts are touched.

## What GitHub checks

`.github/workflows/checks.yml` runs on every push to `pigger` and on every pull request, on Linux, with read access only and without secrets:

| Job | Runs |
| --- | --- |
| Types | `yarn typecheck` |
| Shared packages and scripts | `yarn test:policy`, `yarn test:scripts`, `yarn test:shared-packages:local` |
| Relay | Its unit and integration tests, then the test of two relays on one Redis |
| Command line, in four parts | Its unit tests |
| Command line, integration | `yarn test:import-cycles`, its integration tests, `yarn test:cli:slow` |
| App, in six parts | Its unit tests |
| App, integration and scripts | Its integration tests and the tests of its build scripts |
| End to end | `yarn test:e2e:core:fast` |
| All checks | Fails unless every job above succeeded; the one check a branch rule needs |

`.github/workflows/e2e.yml` runs the slow end-to-end tests and the browser tests. It is started by hand, before a release.

`.github/workflows/install.yml` follows the first steps of the README with the published packages, on Linux and macOS computers that never saw PiggerCode, up to the sign-in. It is started by hand, after a release.

These run nowhere by themselves:

| Tests | Command | Needs |
| --- | --- | --- |
| Sapling: `scmSapling.integration.test.ts` (command line), `sessions.sapling.integration.test.ts` (app), `scm.sessionRpc.sapling.*` (end to end) | The command of their lane; they skip themselves without `sl` | [Sapling](https://sapling-scm.com) on the `PATH` |
| The relay on PostgreSQL and MySQL | `yarn test:db-contract:docker`; the end-to-end tests on them with `yarn test:e2e:core:docker` | Docker |
| Reconnects under stress | `yarn test:stress` | Time |
| Kotlin tests of the app's Android file module (`apps/ui/modules/happier-file-actions/android/src/test`) | Gradle, in a generated Android project | The Android toolchain |
| Cases for macOS and Windows | The command of their lane, on that system | That system |

### Tests that need something of the machine

Some tests start programs of the machine: tmux, sshfs, socat, sshd, ssh-keygen, Python, Bun, or a program in a user namespace of its own. Declare the need with `skipWithout` from `apps/cli/src/testkit/machineNeeds.ts`. On your computer the tests are then skipped where a program is missing. With `CI` set they fail and name it, so that a check never stays green because something was not installed.

### Second tries

Only tests with real processes get a second try, and only with `CI` set: the command line's integration tests and the end-to-end tests. The log marks such a test with `retry x1`. Look into it: it is often a real race.

## Choose checks by the changed contract

| Change | Focused loop | Integration boundary |
| --- | --- | --- |
| Package behavior | Existing owner test through real internal logic | Package typecheck and the affected unit/integration lane |
| Shared schema, catalog, or testkit | Shared owner tests plus an affected consumer | Relevant consumer lanes; producer-only green is insufficient |
| UI flow, layout mode, or selector | Relevant component test | Existing Playwright scenario with explicit viewport, mode, and permissions |
| Process, port, daemon, or session lifecycle | Existing process/testkit test | Owning integration lane; ephemeral ports and observed readiness, not fixed sleeps |
| CI selection, sharding, or root commands | Workflow/runner contracts and selected-file inventory | Prove complete, non-overlapping coverage and a failing final result when any required check fails |
| Installer, packaging, or release control | Canonical source contracts | Candidate-dependent smoke/update and publication checks after the actual artifact exists |

Use shared boundary fixtures and real internal owners. A changed internal export is not a reason to expand a local mock; inventory its callers and update the owning fixture once. Assert stable outcomes rather than old implementation spelling. Remove redundant or obsolete assertions only after identifying the behavior they formerly protected.

Root unit and integration commands collect failures across independent workspaces instead of stopping at the first red package. Package preparation remains a prerequisite; aggregate failure collection cannot expose behavior behind an unavailable build, database, or candidate. Do not call an unexecuted lane successful.

Collect one complete reachable failure set, fix deterministic clusters locally, then rerun affected lanes. Reuse successful evidence when source, dependencies, configuration, command, and environment remain applicable. New source or a previously unreachable candidate boundary can legitimately expose another failure.

## TypeScript toolchain

The repository deliberately separates the compiler from the programmatic TypeScript API:

- `@typescript/native` provides the TypeScript 7 compiler used by first-party typecheck and package-build lanes.
- `typescript` remains the TypeScript 5.9 API consumed by AST tooling and ecosystem integrations such as `prisma-json-types-generator`. Do not replace it with TypeScript 7 until the native release provides a stable compatible API and every consumer supports it.
- `scripts/workspaces/typescriptCommand.mjs` is the only compiler-selection owner. First-party scripts must use `runTypeScriptCli.mjs`, `buildTypeScriptPackageDist.mjs`, or that resolver directly; do not invoke a bare `tsc` shim or resolve `typescript/bin/tsc`.
- `yarn tsc ...` is an intentional convenience command at the repository root and in every TypeScript-owning workspace; it delegates to `runTypeScriptCli.mjs` and therefore uses TypeScript 7 rather than the package-manager bin shim.

The root `devDependencies` own both versions. Package manifests that run TypeScript lanes carry the same values.

## Lane naming and placement

- App integration tests: `*.integration.test.*`, `*.integration.spec.*`, `*.real.integration.test.*`.
- Core e2e slow tests: `packages/tests/suites/core-e2e/**/*.slow.e2e.test.ts`.
- Core e2e fast tests: other `packages/tests/suites/core-e2e/**/*.test.ts`.
- UI Playwright e2e: `packages/tests/suites/ui-e2e/**/*.spec.ts`.
- Stress tests: `packages/tests/suites/stress/**/*.test.ts`.

Treat `test` and `test:unit` as fast lanes. Put Dockerized dependencies, multiprocess setups, or other heavy orchestration into the integration and end-to-end lanes. No test calls a real agent service or uses a real account.

When introducing or moving a lane/pattern, update all relevant places in the same change:

1. package-level scripts/config,
2. root `package.json` lane scripts,
3. `.github/workflows/checks.yml` or `e2e.yml`.

A test file that no script matches is never run. After adding a folder or a new name pattern, see the file in the output of its command.

## UI e2e authoring

- Prefer stable React Native `testID` selectors, queried in Playwright with `getByTestId(...)`.
- Treat e2e `testID`s as API surface; update specs when renaming/removing them.
- Wait for controls to be enabled before clicking.
- Click the real submit/confirm affordance.
- Do not rely on settings-sensitive shortcuts such as Enter-to-send unless the test explicitly configures that setting.
- UI e2e artifacts live under `packages/tests/.project/logs/e2e/ui-playwright/`.
- UI e2e runtime process logs live under `.project/logs/e2e/*ui-e2e*/`.

## Guardrails

- No `.skip`, `.todo` or `.only` in committed tests. A case for one system asks for `process.platform`; one that needs a program uses `skipWithout`.
- No debugging logs in tests.
- No duplicate test intent.
- Evidence must come from trusted runners, not fabricated/manual output.
- Prefer contract-focused assertions over copy/formatting assertions.
