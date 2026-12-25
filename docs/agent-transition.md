# Agent transition (sessions of older versions)

Up to CLI 0.3.83 a chat session could change its agent in place: the daemon stopped the running agent, wrote a divider into
the transcript, and started another agent with a summary of the conversation so far. A session is now the agent's own CLI in
a terminal (see `cli-architecture.md`), which cannot take over another agent's conversation. The daemon no longer offers the
operation, and the app does not ask for it. To continue with another agent, start a new session in the same folder.

This page names what stays, and why.

| What stays | Owner | Why |
| --- | --- | --- |
| The divider in stored transcripts | `packages/protocol/src/sessionAgentTransitionDivider.ts` | Transcripts of such sessions keep it. `readSessionAgentTransitionDividerV1` is the only reader that decides whether a row is a divider; readers that do not know the sidecar show its prose as an ordinary message. |
| The reserved local id `agent-transition:…` | relay: `apps/server/sources/app/session/pending/pendingMessageService.ts`, `apps/server/sources/app/api/socket/sessionUpdateHandler.ts` | An ordinary message must not be able to pass for a divider. |
| The cutover route `POST /v2/sessions/:sessionId/agent-transition/cutover` and the feature `sessions.agentSwitching` (`PIGGERCODE_FEATURE_SESSIONS_AGENT_SWITCHING__ENABLED`, on by default) | relay: `registerSessionAgentTransitionRoute.ts`, `apps/server/sources/app/session/agentTransition/**` | Computers that still run an older CLI can finish an operation they started. |
| Request, result and RPC names | `packages/protocol/src/sessionAgentTransition.ts`, `packages/protocol/src/rpc.ts` | The relay and drafts stored by older apps still parse them. |

A daemon without the operation answers those RPC names like any other unknown method. The relay route, the feature and the
RPC names can go once no computer runs CLI 0.3.83 or older; the divider reader and the reserved local id stay as long as
transcripts are kept.
