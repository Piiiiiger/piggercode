import { realpathSync } from 'node:fs';

export function isClaudeCliJavaScriptFile(cliPath: string): boolean {
  const normalized = typeof cliPath === 'string' ? cliPath.trim() : '';
  // Match the launcher's import path, including extensionless links and links retargeted by updates.
  let launchPath: string;
  try {
    launchPath = realpathSync(normalized);
  } catch {
    // Classification cannot establish a JavaScript target; launching still reports the filesystem failure.
    return false;
  }
  return launchPath.endsWith('.js') || launchPath.endsWith('.cjs') || launchPath.endsWith('.mjs');
}
