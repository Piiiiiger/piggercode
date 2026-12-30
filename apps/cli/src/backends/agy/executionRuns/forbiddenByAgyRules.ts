import type { ForbiddenPath } from '@/agent/executionRuns/sharedFolderSearch/forbiddenPaths';
import { escapeForGlob } from '@/integrations/ripgrep/packagedRipgrep';

/**
 * What the `read_file(…)` rules a run was started with (`prepareAgyReadOnlyStart`) forbid. agy goes by them as they are
 * written (1.6.4, tried with the program): a path means itself with all that is below it, `*` alone everything. A `~` or
 * a pattern has no effect in it; whoever wrote one meant it, so a search leaves that out as well.
 */
export function forbiddenByAgyRules(rules: readonly string[], home: string): ForbiddenPath[] {
  return rules.flatMap((rule) => {
    const path = /^read_file\((.+)\)$/su.exec(rule)?.[1];
    if (path === undefined) return [];
    if (path === '*') return [{ base: '/', pattern: '' }];
    if (path === '~' || path.startsWith('~/')) return [{ base: home, pattern: path.slice(1) }];
    if (path.startsWith('*')) return [{ base: '/', pattern: `**/${path}` }];
    // A relative one also stands there written out for the project.
    if (!path.startsWith('/')) return [];
    return [{ base: '/', pattern: path.split('/').map(escapeForGlob).join('/') }, { base: '/', pattern: path }];
  });
}
