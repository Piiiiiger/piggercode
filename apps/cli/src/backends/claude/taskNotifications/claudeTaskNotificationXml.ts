export type ClaudeTaskNotificationXml = Readonly<{
  taskId: string | null;
  toolUseId: string | null;
  status: string | null;
  summary: string | null;
  result: string | null;
}>;

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readTextContent(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return null;
  const texts: string[] = [];
  for (const item of value) {
    const text = readString(readRecord(item)?.text);
    if (text) texts.push(text);
  }
  return texts.length > 0 ? texts.join('\n') : null;
}

function readXmlTag(source: string, tag: string): string | null {
  const match = source.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'));
  return match?.[1] !== undefined ? readString(match[1]) : null;
}

/** The notification text that a delivered prompt or a queued command carries. */
function readTaskNotificationText(value: unknown): string | null {
  const message = readRecord(value);
  const attachment = message?.type === 'attachment' ? readRecord(message.attachment) : null;
  const text = attachment?.type === 'queued_command'
    ? readString(attachment.prompt)
    : message?.type === 'user' ? readTextContent(readRecord(message.message)?.content) : null;
  return text && /^\s*<task-notification\b/i.test(text) ? text : null;
}

export function parseClaudeTaskNotificationXml(value: unknown): ClaudeTaskNotificationXml | null {
  const text = readTaskNotificationText(value);
  if (!text) return null;
  return {
    taskId: readXmlTag(text, 'task-id'),
    toolUseId: readXmlTag(text, 'tool-use-id'),
    status: readXmlTag(text, 'status'),
    summary: readXmlTag(text, 'summary'),
    result: readXmlTag(text, 'result'),
  };
}
