# Pending delivery architecture

## Who still reads the queue

A session is its agent's own terminal, and a terminal takes no messages from PiggerCode: nothing reads the queue of such a
session, and `piggercode session send` and the agents' send action refuse it
([CLI architecture](cli-architecture.md#session-spawning)). The queue remains for chats, which CLI versions up to 0.3.83
started: one that still runs after an update reads its queue with the version it was started with, and a request to open it
again still wakes that queue (`apps/cli/src/daemon/sessions/publishSessionPendingQueueWake.ts`). The relay and the app keep
their side, described below.
What the chat itself did (which signal of Claude or Codex settles a message, steering, retries) is in this page's history up
to that version.

## Explicit non-interrupting delivery (development)

**Steer now** requests immediate delivery of the exact Pending row without
interrupting the agent. The server claims it as `send` when the foreground is
ready and `steer` while a turn is active. An idle live runner accepts it through
its ordinary prompt path. If active steering is unavailable before provider
effect, the runner retains the same prompt and identity in its existing queue
for the next safe input slot. **Send now** retains its separate interrupt-and-send
behavior.

The server's existing requested action accompanies the claimed provider action
through the runner queue. This preserves the distinction from automatic
`steer_if_active`: when that conditional steer becomes unavailable before effect,
the canonical Pending owner returns it to ordinary delivery admission, including
`after_runtime_idle`. Explicit steering does not require the foreground or
background activity summary to become idle first.

## UI settlement convergence (development)

Provider acceptance carries the exact Pending `localId` to `SessionClient`, which
requests server settlement. The server transaction commits or updates the
transcript message and removes that Pending row before publishing the message
event and the separate Pending count/version event.

The UI's canonical pending snapshot owns exact server-row reconciliation.
Receiving a committed user message whose `localId` matches a displayed
`server_pending` row requests that snapshot, even when the transcript reducer
already contains the identical message. Transcript equality does not establish
Pending freshness. The committed twin alone cannot authorize row removal: a
snapshot may legitimately retain it. Local-outbox reconciliation and repeated
message side effects keep their existing owners; this recovery adds no polling.

The pending snapshot owner coalesces the complete read and reconciliation while
the session's Pending version, transcript, decryption context, and captured
transport lifetime remain unchanged. A newer receipt, transcript update, or local
Pending edit starts a fresh server read, bypassing
generic HTTP in-flight sharing. Publication rejects reads captured before the
current Pending version, including first-open sessions with no loaded transcript
sequence. Socket receipts publish their version before awaiting transcript
materialization; row retirement still waits for that materialization. Existing
acceptance and committed-sequence fences continue to protect in-flight sends and
legitimate durable Pending/transcript coexistence.

In development source, acceptance fences bind to the refresh outstanding when
HTTP success arrives. Waiting for response-body identity validation cannot attach
that earlier acceptance to a newer read that already proves row removal. The
shared requested-action entry point reconciles the exact session on row
`not-found` and `action-conflict`, then preserves the original action error. This
covers Send now, steering, and resume actions without UI-owned row removal.

To distinguish settlement from display failures, inspect the canonical Pending
read for the exact session and `localId`. A retained server row points to
acceptance or settlement; an absent server row with a stale mounted Pending row
points to client convergence. Host contention can delay either path and is not
itself evidence of a projection defect.

## Current Queue V2 activation ownership

Pending Queue V2 remains the sole durable owner of message custody, ordering, and exact-row actions. An inactive-session start request is a small session-level authorization for one exact eligible queued row; it is not another message-delivery state machine and does not change that row's delivery priority.

- The server transaction that mutates Pending rows is the only writer of the current activation authorization. Pending Input V2 accepts `resumeWhenAvailable` as a mutation command, applies it atomically to the existing Session authorization, and never persists it as a second row-level desired state.
- `Session.lastActiveAt` is the lifecycle fence. An authorization at or before that value is stale and is not projected. Publisher activity therefore invalidates an old start request without a second client-owned timestamp.
- The Pending activation hint is lossy notification only. The authorization persisted on `Session` is authoritative.
- The only unattended starter is the daemon on the session's exact owning machine, up to CLI 0.3.83. It consumes live hints and one finite reconnect scan through the same activator, re-reads the session and exact Pending row, and then uses the existing inactive-session resume path. A newer daemon starts nothing for a queued message, since the terminal it would open does not read it, and does not advertise the support.
- Machine unreachability leaves the request in `waiting`. A genuine terminal inability to start records `failed`; it is not retried merely because a daemon reconnects. When the machine is reachable, explicit **Retry** uses the canonical manual resume action. While it is offline, **Process when online** re-arms the same exact Session authorization without changing the row's delivery action.
- Current clients delegate unattended starts only when the server advertises Pending Input V2 and the exact target machine advertises daemon activation support. Otherwise they retain the released direct-resume compatibility path.
- The account preference has one three-state owner. All ordinary inactive/offline input persists as FIFO `enqueue`. `when_available` additionally arms the exact Session authorization; `online_only` makes at most one user-present UI resume attempt when the exact machine is currently reachable; `manual` only persists the row. The default is `online_only`.
- Neither `when_available` nor `online_only` changes an ordinary row to `send_now`; that action remains reserved for an explicit immediate-delivery request. If reachability changes or an `online_only` attempt fails, Pending custody remains without authorization for a later unattended start.
- The banner action **Process when online** re-arms the exact Session authorization. **Retry** uses the existing manual resume action when the machine is reachable. **Keep queued** clears the authorization and preserves FIFO delivery. These actions do not change the account preference or create a second activation path.

This design intentionally has no polling loop, lease, generation, retry counter, or client-side activation clock. Pending owns the payload; the server owns activation intent; session activity fences staleness; and the daemon owns process start.
