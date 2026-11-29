import { closeSync, openSync, readSync, statSync } from 'node:fs';

export type RunningToolSummary = Readonly<{
  name: string;
  target?: string;
}>;

export type RunningAgentSummary = Readonly<{
  label: string;
  detail?: string;
}>;

export type ActiveTodoSummary = Readonly<{
  content: string;
  doneCount: number;
  totalCount: number;
}>;

export type PanelActivitySummary = Readonly<{
  tools: readonly RunningToolSummary[];
  agents: readonly RunningAgentSummary[];
  todo?: ActiveTodoSummary | null;
}>;

const TAIL_BYTES = 131_072;

function extractClaudeToolTarget(name: string, input: Record<string, unknown>): string | undefined {
  switch (name) {
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'NotebookEdit': {
      const file = input.file_path ?? input.notebook_path ?? input.path;
      return typeof file === 'string' ? file.split('/').filter(Boolean).at(-1) : undefined;
    }
    case 'Glob':
    case 'Grep':
      return typeof input.pattern === 'string' ? input.pattern : undefined;
    case 'Bash':
      return typeof input.command === 'string' ? input.command.replace(/\s+/g, ' ').trim() : undefined;
    case 'WebSearch':
      return typeof input.query === 'string' ? input.query : undefined;
    default:
      return undefined;
  }
}

export function readClaudeTranscriptActivity(transcriptPath: string | null | undefined): PanelActivitySummary | null {
  if (!transcriptPath) return null;
  let st;
  try {
    st = statSync(transcriptPath);
  } catch {
    return null;
  }
  if (st.size <= 0) return null;

  const start = Math.max(0, st.size - TAIL_BYTES);
  const length = st.size - start;
  const buf = Buffer.allocUnsafe(length);
  let fd: number | null = null;
  let raw = '';
  try {
    fd = openSync(transcriptPath, 'r');
    const n = readSync(fd, buf, 0, length, start);
    raw = buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }

  const lines = raw.split('\n');
  if (start > 0 && lines.length > 1) {
    lines.shift();
  }

  const inFlightTools = new Map<string, RunningToolSummary>();
  const inFlightAgents = new Map<string, RunningAgentSummary>();
  let latestTodos: Array<{ content: string; status: string }> = [];

  for (const line of lines) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.isSidechain === true) continue;
    const msg = entry.message as Record<string, unknown> | undefined;
    const content = msg?.content ?? entry.content;
    if (!Array.isArray(content)) continue;

    for (const block of content as Array<Record<string, unknown>>) {
      if (block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        const input = (block.input as Record<string, unknown> | undefined) ?? {};
        if (block.name === 'Task' || block.name === 'Agent') {
          const kind = typeof input.subagent_type === 'string' ? input.subagent_type : 'agent';
          const desc = typeof input.description === 'string' ? input.description : undefined;
          inFlightAgents.set(block.id, { label: `${kind} agent`, ...(desc ? { detail: desc } : {}) });
        } else if (block.name === 'TodoWrite' && Array.isArray(input.todos)) {
          latestTodos = (input.todos as Array<Record<string, unknown>>)
            .filter((t) => typeof t?.content === 'string' && typeof t?.status === 'string')
            .map((t) => ({ content: String(t.content), status: String(t.status) }));
        } else {
          const target = extractClaudeToolTarget(block.name, input);
          inFlightTools.set(block.id, { name: block.name, ...(target ? { target } : {}) });
        }
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        inFlightTools.delete(block.tool_use_id);
        inFlightAgents.delete(block.tool_use_id);
      }
    }
  }

  const activeTodo = latestTodos.find((t) => t.status === 'in_progress' || t.status === 'running');
  const doneCount = latestTodos.filter((t) => t.status === 'completed' || t.status === 'done').length;

  if (inFlightTools.size === 0 && inFlightAgents.size === 0 && !activeTodo) {
    return null;
  }

  return {
    tools: [...inFlightTools.values()].slice(-2),
    agents: [...inFlightAgents.values()].slice(-2),
    todo: activeTodo
      ? { content: activeTodo.content, doneCount, totalCount: latestTodos.length }
      : null,
  };
}
