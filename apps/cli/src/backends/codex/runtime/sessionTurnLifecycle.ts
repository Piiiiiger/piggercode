import type { CodexToolResponse } from '../types';

export function extractCodexToolErrorText(response: CodexToolResponse): string | null {
  if (!response?.isError) {
    return null;
  }
  const text = (response.content || [])
    .map((c) => (c && typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
  return text || 'Codex error';
}

export function extractMcpToolCallResultOutput(result: unknown): unknown {
  if (result && typeof result === 'object') {
    const record = result as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(record, 'Ok')) {
      return (record as any).Ok;
    }
    if (Object.prototype.hasOwnProperty.call(record, 'Err')) {
      return (record as any).Err;
    }
    if (Object.prototype.hasOwnProperty.call(record, 'output')) {
      return (record as any).output;
    }
    if (Object.prototype.hasOwnProperty.call(record, 'result')) {
      return (record as any).result;
    }
  }
  return result;
}
