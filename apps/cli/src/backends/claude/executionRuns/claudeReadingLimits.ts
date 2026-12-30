import { resolveHomeDirFromEnvironment } from '@piggercode/cli-common/providers';
import { z } from 'zod';

import type { ReadingLimits } from '@/agent/executionRuns/sharedFolderSearch/createSharedFolderSearch';
import type { ForbiddenPath } from '@/agent/executionRuns/sharedFolderSearch/forbiddenPaths';

import { resolveConfiguredClaudeConfigDir } from '../utils/resolveConfiguredClaudeConfigDir';

/** Claude Code's answer when it is asked for its settings: what each place that has some says (2.1.358). */
const SettingsAnswerSchema = z.object({
  sources: z.array(z.object({
    source: z.string(),
    settings: z.object({
      permissions: z.object({
        deny: z.array(z.string()).optional(),
        blockReadsOutsideWorkingDirectories: z.boolean().optional(),
      }).optional(),
    }),
  })),
});

/**
 * What `permissions.deny` of one of Claude Code's settings forbids to read (2.1.358, tried with the program). Its rules
 * are written as in a .gitignore, with their own ways to say where a path counts from; braces stand for themselves, and
 * so does a `!` or `^` at the start of a set of characters.
 */
function forbiddenByRules(rules: readonly string[], at: Readonly<{
  cwd: string;
  home: string;
  /** The folder these settings are for: their own one for the user's, the run's for any others. */
  settingsFolder: string;
}>): ForbiddenPath[] {
  return rules.flatMap((rule) => {
    if (rule === 'Read') return [{ base: '/', pattern: '' }];
    const written = /^Read\((.+)\)$/su.exec(rule)?.[1];
    if (written === undefined) return [];
    const pattern = written
      // Claude Code takes one level of backslashes off before it reads the rest as a pattern.
      .replace(/\\([()\\])/gu, '$1')
      .replace(/(?<=.)\/\*\*$/su, '')
      .replace(/[{}]/gu, '\\$&')
      .replace(/(?<!\\)\[([!^])([^\]]+)\]/gu, '[$2$1]');
    if (pattern.startsWith('//')) return [{ base: '/', pattern }];
    if (pattern === '~' || pattern.startsWith('~/')) return [{ base: at.home, pattern: pattern.slice(1) }];
    if (pattern.startsWith('/')) return [{ base: at.settingsFolder, pattern }];
    const path = pattern.replace(/^(?:\.\/)+/u, '').replace(/\/+$/u, '');
    return [{ base: at.cwd, pattern: path.includes('/') ? path : `**/${path}` }];
  });
}

/** What Claude Code, started in `cwd` with `env`, may not read by its settings. Null for an answer of an unknown form. */
export function claudeReadingLimits(settingsAnswer: unknown, at: Readonly<{ cwd: string; env: NodeJS.ProcessEnv }>): ReadingLimits | null {
  const settings = SettingsAnswerSchema.safeParse(settingsAnswer).data;
  if (!settings) return null;
  const home = resolveHomeDirFromEnvironment(at.env);
  return {
    forbidden: settings.sources.flatMap(({ source, settings: { permissions } }) => forbiddenByRules(permissions?.deny ?? [], {
      cwd: at.cwd,
      home,
      settingsFolder: source === 'userSettings' ? resolveConfiguredClaudeConfigDir({ env: at.env }) : at.cwd,
    })),
    onlyRunFolder: settings.sources.some(({ settings: { permissions } }) => permissions?.blockReadsOutsideWorkingDirectories === true),
  };
}
