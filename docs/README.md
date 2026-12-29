# PiggerCode documentation

[deployment.md](deployment.md) is for people who run PiggerCode: installation, HTTPS, accounts, updates, backups and settings. The other pages are for people who work on the code. PiggerCode is a fork of Happier, and the code, file names and wire formats still use that name in places.

## Index
- protocol.md: Wire protocol (WebSocket), payload formats, sequencing, and concurrency rules.
- api.md: HTTP endpoints and authentication flows.
- encryption.md: Encryption boundaries, on-wire encoding, and session storage modes.
- feature-gating.md: Canonical feature catalog, payload, policy, and gate-consumption contracts.
- compatibility.md: Released/predecessor baselines, mixed-version seams, rollout directions, and compatibility-path lifecycle.
- agent-transition.md: What stays of changing the agent inside a session, for transcripts and computers of older versions.
- pending-delivery.md: The queue of messages a chat of an older version still reads — ownership and settlement.
- project-map.md: The project map — file format, owners, saving and conflicts, and how prompts are made from it.
- testing.md: Repository test lanes, placement rules, and e2e conventions.
- binary-runtime.md: How the packages are built and released, and the rules for programs that run without Node.
- backend-architecture.md: Internal backend structure, data flow, and key subsystems.
- deployment.md: How to install, run, update and back up the relay and the computers, and every setting.
- cli-architecture.md: CLI and daemon architecture and how they interact with the server.
- codex-feature-matrix.md: What PiggerCode does with Codex and where that code is.
- claude-feature-matrix.md: What PiggerCode does with Claude Code and where that code is.
- acp-provider-feature-matrix.md: Canonical-source map for shared ACP agent behavior and documentation boundaries.
- upstream.md: The upstream Happier commit PiggerCode has been reviewed through, and what each review ported or deferred.
- agents-catalog.md: Where the facts about each agent live, and how to add or change one.
- tool-normalization.md: How the agents' tool calls are turned into one shape for the app.
- agent-craft.md: How coding agents are expected to work in this repository.

## Conventions
- Paths and field names reflect the current implementation in `apps/server`.
- Examples are illustrative; the canonical source is the code.
