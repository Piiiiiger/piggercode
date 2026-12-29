---
name: happier-session-control
description: Manage Happier sessions and execution runs through the CLI JSON contract, and create independent Happier diagnosis sessions with explicit ownership, safe options, and fire-and-forget presentation semantics.
metadata: {"openclaw":{"requires":{"bins":["piggercode"]},"homepage":"https://github.com/Piiiiiger/piggercode"}}
---

# Happier Session Control (CLI JSON)

This skill enables an agent framework (for example OpenClaw) to control Happier sessions using the `piggercode` CLI in `--json` mode.

## Prerequisites

- The `piggercode` CLI is installed and authenticated.
- If using multiple servers/profiles, pass server selection flags **before** `session` (prefix-only):
  - `piggercode --server <profile-id-or-name> session list --json`
  - `piggercode --server-url <url> --webapp-url <url> session list --json`

## Contract

All JSON outputs are a pure-stdout envelope:

```json
{ "v": 1, "ok": true, "kind": "...", "data": {} }
```

or:

```json
{ "v": 1, "ok": false, "kind": "...", "error": { "code": "..." } }
```

Common error codes to handle:

- `not_authenticated`: run `piggercode auth login` on the host (or mount/provide a valid `PIGGERCODE_HOME_DIR`).
- `session_id_ambiguous`: pick deterministically from `error.candidates` (prefer exact id; otherwise ask the user).
- `session_not_found`: call `piggercode session list --json` and retry.
- `unsupported`: feature disabled by server policy or backend doesn’t support the requested intent.

When `data.kind` is `approval_request_created`, the user has set this action to ask first and nothing ran. Tell the user that the request is in the inbox of the app; do not approve it yourself.

## Independent session delegation

Use an independent Happier session only when the user asks for new sessions or when an invoking workflow explicitly selects that topology. Native subagents remain the owner for in-session delegation.

When an independent session owns a complete work bundle:

- create it with a self-contained `initialMessage`, descriptive `title` and `tag`, the intended repository `path`, and only user-selected or safely resolved machine/profile/backend/model options;
- use canonical `read-only` permission mode for diagnosis when the selected backend supports it, plus an explicit no-write constraint in the brief. Permission modes are backend-applied policy, not a universal security sandbox; do not overclaim enforcement;
- treat a successful accepted spawn as the triage lane's completion for that bundle;
- return the new session id/title and allocation to the user, then stop by default;
- let the spawned session present its diagnosis directly to the user;
- do not wait for idle or pull its transcript merely to re-present the same result;
- do not instruct the spawned session to create further independent sessions unless the user explicitly requested recursive orchestration.

Use monitoring only when the user asks the parent to supervise, consolidate, or continue after the child. In that case `session.wait.idle` tells when the child is idle; it is not part of the default spawn flow.

A session is its agent's own terminal. Its conversation stays with that agent, so `session.transcript.get` and `session history` have nothing to return, and it takes no messages from outside, so `session.message.send` and `session send` are refused. Put everything the child needs into `initialMessage`; when the parent needs the result, have the child write it to a file. Only a chat that a CLI version up to 0.3.83 started has a transcript here, and takes messages while it still runs.

The Happier MCP action ids are:

- `session.spawn_new` — accepts `initialMessage`, `title`, `tag`, `path`, `machineId`, `profileId`, backend/model selection, and `permissionMode`;
- `session.wait.idle` — optional monitoring;
- `session.transcript.get`, `session.message.send` — only for chats of CLI versions up to 0.3.83 (see above).

The MCP binding names are `session_spawn_new`, `session_wait_idle`, `session_transcript_get`, and `session_message_send`. When actions are unavailable, use the corresponding CLI JSON commands below where the needed options are supported, or report the missing capability instead of silently changing topology.

## Auth Commands (JSON)

Check auth status without scraping human output:

```bash
piggercode auth status --json
```

## Session Commands

List sessions:

```bash
piggercode session list --json
```

Inspect session status (server snapshot):

```bash
piggercode session status <session-id-or-prefix> --json
```

Inspect session status with a best-effort live refresh:

```bash
piggercode session status <session-id-or-prefix> --live --json
```

Start a session with its first message:

```bash
piggercode session create --path <folder> --backend claude --title "<title>" --prompt "<message>" --json
```

Send a message to a chat of a CLI version up to 0.3.83 (a session of today is a terminal and refuses it):

```bash
piggercode session send <session-id-or-prefix> "<message>" --json
```

Send such a chat a message and wait until it is idle:

```bash
piggercode session send <session-id-or-prefix> "<message>" --wait --timeout 300 --json
```

Wait for a session to become idle:

```bash
piggercode session wait <session-id-or-prefix> --timeout 300 --json
```

Stop a session:

```bash
piggercode session stop <session-id-or-prefix> --json
```

Read the history of such a chat (compact is recommended for prompt stuffing):

```bash
piggercode session history <session-id-or-prefix> --limit 50 --format compact --json
```

## Execution Run Commands

Start an execution run:

```bash
piggercode session run start <session-id-or-prefix> --intent review --backend claude --json
```

List runs for a session:

```bash
piggercode session run list <session-id-or-prefix> --json
```

Get a run:

```bash
piggercode session run get <session-id-or-prefix> <run-id> --include-structured --json
```

Send input to a run:

```bash
piggercode session run send <session-id-or-prefix> <run-id> "<message>" --json
```

Stop a run:

```bash
piggercode session run stop <session-id-or-prefix> <run-id> --json
```

Execute an action on a run:

```bash
piggercode session run action <session-id-or-prefix> <run-id> <action-id> --input-json '<json>' --json
```

Wait for a run to finish:

```bash
piggercode session run wait <session-id-or-prefix> <run-id> --timeout 300 --json
```

Stream turn IO for a streaming run (e.g. `intent=voice_agent`):

```bash
piggercode session run stream-start <session-id-or-prefix> <run-id> "<message>" --json
piggercode session run stream-read <session-id-or-prefix> <run-id> <stream-id> --cursor 0 --json
piggercode session run stream-cancel <session-id-or-prefix> <run-id> <stream-id> --json
```

## Server Commands (JSON)

List server profiles:

```bash
piggercode server list --json
```

Current active server:

```bash
piggercode server current --json
```

Add a server profile non-interactively:

```bash
piggercode server add --name "My Server" --server-url https://example.com --webapp-url https://example.com --use --json
```

Switch active server:

```bash
piggercode server use <id-or-name> --json
```

Remove a server profile:

```bash
piggercode server remove <id-or-name> --force --json
```

Probe server reachability/version:

```bash
piggercode server test [<id-or-name>] --json
```

Set a one-off custom server as active:

```bash
piggercode server set --server-url https://example.com --webapp-url https://example.com --json
```
