import { isAbsolute, posix } from 'node:path';

import { parseProjectMap, type ProjectMapDoc, type ProjectMapNode } from '@piggercode/protocol';

import { classifyAuditExecutionError } from '@/agent/auditDiscussion/auditModelRouting';

const countItems = (node: ProjectMapNode): number => node.children.reduce((sum, child) => sum + 1 + countItems(child), 0);

/** The text as a map. Without a title or with fewer than two items it is something an AI said instead of one. */
function asMap(text: string): ProjectMapDoc | null {
  const doc = parseProjectMap(text);
  return doc.root.name && countItems(doc.root) >= 2 ? doc : null;
}

/** The map in an AI's answer: the last code block that is one, else what stands from the first title to the last item. */
export function findProjectMap(answer: string): ProjectMapDoc | null {
  const text = answer.replace(/\r\n?/g, '\n');
  for (const block of [...text.matchAll(/^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1[ \t]*$/gm)].reverse()) {
    const map = asMap(block[2]!);
    if (map) return map;
  }
  const lines = text.split('\n');
  const title = lines.findIndex((line) => /^#\s+\S/.test(line));
  while (lines.length > 0 && !/^\s*[-*+]\s+\S/.test(lines.at(-1)!)) lines.pop();
  return title >= 0 ? asMap(lines.slice(title).join('\n')) : null;
}

/** Whether an answer is nothing but the notice of a used-up quota, which some agents give as their answer. */
export function isLimitNotice(answer: string): boolean {
  const notice = answer.trim();
  return !notice.includes('\n') && classifyAuditExecutionError(notice).kind === 'usage_limit';
}

/** A path as the map says it, relative to the project's folder; null for one that does not plainly stay in it. */
export function pathInProject(path: string): string | null {
  const clean = posix.normalize(path).replace(/\/+$/, '');
  return isAbsolute(clean) || clean === '' || clean === '.' || clean === '..' || clean.startsWith('../') ? null : clean;
}

/** The item and all below it with only paths the project has. One that was nothing but its path keeps that as its name. */
export async function keepRealPaths(node: ProjectMapNode, has: (path: string) => Promise<boolean>): Promise<ProjectMapNode> {
  const path = node.path && pathInProject(node.path);
  const isThere = Boolean(path) && await has(path!);
  const children: ProjectMapNode[] = [];
  for (const child of node.children) children.push(await keepRealPaths(child, has));
  return { ...node, path: isThere ? path! : '', name: node.name || (isThere ? '' : node.path), children };
}
