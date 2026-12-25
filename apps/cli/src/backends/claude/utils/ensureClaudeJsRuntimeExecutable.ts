import { ensureJavaScriptRuntimeExecutable } from '@/runtime/js/ensureJavaScriptRuntimeExecutable';
import { isBun } from '@/utils/runtime';

export async function ensureClaudeJsRuntimeExecutable(): Promise<string | undefined> {
  return await ensureJavaScriptRuntimeExecutable({ isBunRuntime: isBun() }) ?? undefined;
}
