# Tool calls: one shape for every agent

When an agent works through PiggerCode, every tool it uses (reading a file, running a command, changing a file) reaches the
command line as a tool call and its result, named and shaped the way that agent does it. Before they are stored they are
brought into one shape, so that no reader has to know which agent they came from.

## Where tool calls come from

- **Background runs** (reviews, plans, delegation, voice, audits): Claude through its Agent SDK, Codex through its app server
  (or its ACP or MCP program), Antigravity through ACP. The host session stores their tool calls in the shape below.
- **Conversations found on a computer** are read from the agent's own files and are not stored: Codex's rollouts are mapped by
  `apps/cli/src/backends/codex/rollout/**`, with the tool names of `backends/codex/localControl/rolloutToolNameMapping.ts`;
  the lines of Claude's transcripts go to the app as they are.
- **Chats** that CLI versions up to 0.3.83 started stored theirs in the same shape.

A session's terminal stores none: the agent shows its tools on its own screen.

## The shape (V2)

The names, the input and result schemas of each tool and the schema of `_happier` live in `packages/protocol/src/tools/v2/*`
(import `@piggercode/protocol/tools/v2`, or `@piggercode/protocol`). A stored input or result carries:

- `_happier`: `v: 2`, `protocol` (`acp | codex | claude`), `provider` (the agent), `rawToolName`, `canonicalToolName`
- `_raw`: what the agent sent, shortened

Older development sessions may hold `_happy` instead of `_happier`; readers accept both.

- `_happier.canonicalToolName` is a string, not a closed list, so a new tool name can ship before the protocol package knows
  it. Most schemas are permissive, because agents change their tools; they are enforced in tests, not at runtime.
- An unknown tool is never dropped: it keeps its name, and `_raw` keeps the evidence.
- Tools of MCP servers keep their name (`mcp__<server>__<tool>`).
- Starting a subagent is `SubAgent`; `Task` and `Agent` are its older names.

Code: `apps/cli/src/agent/tools/normalization/index.ts` (`canonicalizeToolNameV2` chooses the name) and `families/*` beside it
(one file per kind of tool). `apps/cli/src/api/session/sessionOutboundMessageNormalization.ts` applies it to what a session
stores.

## Who reads it

The app draws no tool calls. It reads them to know which files changed
(`apps/ui/sources/sync/domains/session/changes/**`, `apps/ui/sources/scm/refresh/workspaceMutationDetection/**`);
`apps/ui/sources/sync/typesRaw/**` accepts every stored format, also Claude's transcript lines and the older ones.

## Permission requests of an ACP program

A permission request belongs to the exact conversation and prompt that admitted it. `AcpBackend` withdraws one without a
current owner with the protocol's `cancelled` outcome and a warning that is on by default, before it changes the state of a
tool or asks a policy, and checks the prompt again after a decision that took time: an old answer cannot reach the next prompt
or a tool id used again.

## Traces and fixtures

A trace records the real tool calls of an agent as JSONL. `PIGGERCODE_TOOL_TRACE=1` switches it on;
`PIGGERCODE_TOOL_TRACE_DIR` chooses the folder (default `$PIGGERCODE_HOME_DIR/tool-traces`) and
`PIGGERCODE_TOOL_TRACE_FILE` one file. Code: `apps/cli/src/agent/tools/trace/toolTrace.ts`.

Representative calls are kept in `apps/cli/src/agent/tools/normalization/__fixtures__/tool-trace-fixtures.v1.json`; which ones
is decided by `apps/cli/scripts/tool-trace-fixtures.v1.allowlist.txt`. From `apps/cli`:

```bash
yarn tool:trace:fixtures:v1 --write
```

This reads every trace in the trace folder; `--in <file>` takes one file.

The tests `fixtures.v1.*.test.ts` run the normalization over these calls and check the chosen name, `_happier`, and the
important changes of shape (a command run by any agent becomes `Bash`, the error of a failed result is found). They are not a
snapshot of every field.

## When an agent changes its tools

1. Switch the trace on and repeat the tool calls.
2. Add their keys to the allowlist and write the fixtures again.
3. Change the family and the name mapping, with a test that failed before.
4. Run `yarn workspace @piggercode/cli test`.
