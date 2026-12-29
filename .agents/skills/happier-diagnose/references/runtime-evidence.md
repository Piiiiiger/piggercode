# Happier runtime evidence

Use only the sections relevant to the incident. Paths and commands are discovery aids, not proof; verify current output and installed-version behavior.

## Session context

Prefer copied Session info metadata when available. Useful fields include `sessionLogPath`, `flavor`, provider session ID, `host`, `path`, `version`, `os`, `hostPid`, `happyHomeDir`, `machineId`, and `startedBy`.

With only a Happier session ID, use the `happier-session-control` contract:

```bash
piggercode session status <session-id-or-prefix> --json
```

For daemon-wide incidents, session metadata may be unnecessary.

## Structured runtime diagnostics

When daemon, server, auth, process, version, or connectivity state is material:

```bash
piggercode doctor --json
piggercode auth status --json
```

Interpret the returned fields rather than assuming that command success means the subsystem is healthy.

## Happier homes and logs

Trust `metadata.happyHomeDir` and `metadata.sessionLogPath` over guesses. `$PIGGERCODE_HOME_DIR` can override defaults. Common homes include:

- release: `~/.piggercode/`;
- preview: `~/.piggercode-preview/`;
- development: `~/.piggercode-dev/`;
- custom: the configured home.

Primary session evidence is `metadata.sessionLogPath`. When absent, search the resolved home for the `hostPid`:

```bash
find "<happyHomeDir>/logs" -maxdepth 1 -name "*-pid-<hostPid>.log" -not -name "*-daemon.log"
```

Daemon evidence is normally the relevant `*-daemon.log` in the same home. Correlate by time and process identity; stale daemon logs may remain.

## Claude transcript

When the session flavor is Claude and `claudeSessionId` is available:

```bash
find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -maxdepth 2 -type f -name "<claudeSessionId>.jsonl"
```

Resume may create a newer transcript ID containing prior history. If the exact ID is absent, use session/log timing and recent project transcripts to identify the active file rather than assuming a filename.

## Codex transcript

Codex rollouts can be date-partitioned, legacy-flat, or archived:

```bash
find "${CODEX_HOME:-$HOME/.codex}" -type f \( -name "rollout-*-<codexSessionId>.jsonl" -o -name "rollout-*-<codexSessionId>.json" \) 2>/dev/null
```

For connected-services sessions, the same layout may exist under:

```text
<happyHomeDir>/servers/<serverId>/daemon/connected-services/homes/<connectedServiceId>/<profileId>/codex/codex-home/
```

Search that root only when session metadata or standard-path results indicate it is relevant.

## Antigravity evidence

An Antigravity session names its conversation in `agySessionId`. The CLI keeps each conversation in one SQLite file, and the list of all of them in `conversation_summaries.db`:

```bash
ls ~/.gemini/antigravity-cli/conversations/<agySessionId>.db
```

They lie in the computer's own home whatever account the session uses. Open them read-only.

## Source and contract correlation

Use current workspace source when diagnosing the current checkout. For an installed release, inspect the source corresponding to `metadata.version` when decision-material. The repository has rolling tags only: `cli-stable`, `ui-desktop-stable` and `ui-android-stable` name the source of the newest release of each part:

```bash
git clone --depth 1 --branch cli-stable https://github.com/Piiiiiger/piggercode "<temporary-directory>"
```

For an older installed version, compare its release date with the history and report that basis rather than implying exact version correspondence. Relevant owners commonly live under:

- `apps/cli/src/`;
- `apps/server/sources/`;
- `apps/ui/sources/`;
- `packages/protocol/src/`;
- repository runtime, compatibility, provider, encryption, and CLI architecture docs.

Use source when it establishes reachability, ownership, state transitions, or the meaning of a log event—not only after every log-reading path is exhausted.

## Evidence patterns worth recognizing

These are hypotheses to verify, not a checklist or exhaustive taxonomy:

- auth missing/expired: structured auth status or a correlated 401/403;
- daemon down/stale: doctor/process state and daemon identity disagree;
- server/connectivity failure: correlated transport failures or timeouts;
- provider rate limit/credentials: provider transcript and surfaced status agree;
- encryption/key mismatch: explicit envelope/decryption failure with mode/key evidence;
- unavailable RPC/capability: stable error plus current policy/capability result;
- version or stale-artifact mismatch: runtime identity differs from the source/bundle assumed by the test;
- terminal/tmux attach failure: attachment state or fallback reason demonstrates it.

Do not infer a root cause from the category label alone.
