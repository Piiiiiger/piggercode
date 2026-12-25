# Happier Docs

This folder documents how Happier works internally, with a focus on protocol, backend architecture, deployment, and the CLI tool. Start here for internal technical documentation.

## Index
- protocol.md: Wire protocol (WebSocket), payload formats, sequencing, and concurrency rules.
- api.md: HTTP endpoints and authentication flows.
- encryption.md: Encryption boundaries, on-wire encoding, and session storage modes.
- feature-gating.md: Canonical feature catalog, payload, policy, and gate-consumption contracts.
- compatibility.md: Released/predecessor baselines, mixed-version seams, rollout directions, and compatibility-path lifecycle.
- agent-transition.md: What stays of changing the agent inside a session, for transcripts and computers of older versions.
- pending-delivery.md: The queue of messages a chat of an older version still reads — ownership, settlement, and the abandoned Attempt V1 design.
- project-map.md: The project map — file format, owners, saving and conflicts, and how prompts are made from it.
- testing.md: Repository test lanes, placement rules, and e2e conventions.
- binary-runtime.md: Binary-safe runtime rules and bundled internal workspace packaging.
- backend-architecture.md: Internal backend structure, data flow, and key subsystems.
- deployment.md: How to deploy the backend and required infrastructure.
- cli-architecture.md: CLI and daemon architecture and how they interact with the server.
- codex-feature-matrix.md: What PiggerCode does with Codex and where that code is.
- claude-feature-matrix.md: What PiggerCode does with Claude Code and where that code is.
- acp-provider-feature-matrix.md: Canonical-source map for shared ACP agent behavior and documentation boundaries.
- issue-triage.md: How the GitHub issue triage workflows are wired to maintainer tooling.
- upstream.md: The upstream Happier commit PiggerCode has been reviewed through, and what each review ported or deferred.

## Conventions
- Paths and field names reflect the current implementation in `apps/server`.
- Examples are illustrative; the canonical source is the code.
