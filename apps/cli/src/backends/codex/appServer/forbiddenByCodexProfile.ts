import type { ForbiddenPath } from '@/agent/executionRuns/sharedFolderSearch/forbiddenPaths';
import { escapeForGlob } from '@/integrations/ripgrep/packagedRipgrep';

function readRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * The rules about files of a permission profile and of those it extends (Codex reads no settings in which one extends
 * itself). Its own count first, place by place.
 */
function readFileRules(profiles: Record<string, unknown>, name: unknown): Record<string, unknown> {
    const profile = typeof name === 'string' ? readRecord(profiles[name]) : null;
    if (!profile) return {};
    const rules = readFileRules(profiles, profile.extends);
    for (const [place, access] of Object.entries(readRecord(profile.filesystem) ?? {})) {
        const [own, extended] = [readRecord(access), readRecord(rules[place])];
        rules[place] = own && extended ? { ...extended, ...own } : access;
    }
    return rules;
}

/** What the user's default permission profile forbids to read, as another profile's `filesystem` can take it over. */
export function readForbiddenFiles(settings: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const rules = readFileRules(readRecord(settings.permissions) ?? {}, settings.default_permissions);
    const forbidden: Record<string, unknown> = {};
    for (const [place, access] of Object.entries(rules)) {
        const denied = Object.entries(readRecord(access) ?? {}).filter(([, inPlace]) => inPlace === 'deny');
        if (denied.length > 0) forbidden[place] = Object.fromEntries(denied);
        // A number says how deep Codex looks for what a pattern means (`glob_scan_max_depth`).
        else if (access === 'deny' || typeof access === 'number') forbidden[place] = access;
    }
    return forbidden;
}

/**
 * What those rules forbid (Codex 0.180.0, tried with the program): a path without `*`, `?` and `[` means just itself
 * with all that is below it, any other is a pattern. Null when they name a place this version does not know.
 */
export function forbiddenByCodexProfile(
    files: Readonly<Record<string, unknown>>,
    at: Readonly<{ cwd: string; home: string }>,
): ForbiddenPath[] | null {
    const forbidden: ForbiddenPath[] = [];
    for (const [place, access] of Object.entries(files)) {
        if (typeof access === 'number') continue;
        const [base, start] = place === ':workspace_roots' ? [at.cwd, '']
            : place.startsWith('/') ? ['/', place]
                : place === '~' || place.startsWith('~/') ? [at.home, place.slice(1)] : [null, ''];
        if (base === null) return null;
        for (const inPlace of access === 'deny' ? [''] : Object.keys(readRecord(access) ?? {})) {
            const path = inPlace ? `${start}/${inPlace}` : start;
            forbidden.push({ base, pattern: /[*?[]/u.test(path) ? path : path.split('/').map(escapeForGlob).join('/') });
        }
    }
    return forbidden;
}
