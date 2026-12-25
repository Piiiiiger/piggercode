import { describe, expect, it } from 'vitest';

import {
    expandHomeRelativePath,
    normalizeSessionHandoffTargetPathForLocalMachine,
    resolveSessionHandoffLocalHomeDir,
} from './sessionHandoffPathNormalization';

describe('sessionHandoffPathNormalization', () => {
    it('expandHomeRelativePath expands ~/', () => {
        expect(expandHomeRelativePath({
            path: '~/.piggercode/wsrepl-qa-fixtures/large-repo',
            homeDir: '/home/guest',
        })).toBe('/home/guest/.piggercode/wsrepl-qa-fixtures/large-repo');
    });

    it('expandHomeRelativePath expands Windows home-relative paths', () => {
        expect(expandHomeRelativePath({
            path: '~\\.piggercode\\wsrepl-qa-fixtures\\large-repo',
            homeDir: 'C:\\Users\\guest\\',
        })).toBe('C:\\Users\\guest/.piggercode/wsrepl-qa-fixtures/large-repo');
    });

    it('normalizeSessionHandoffTargetPathForLocalMachine rebases /.piggercode/ paths onto the local home', () => {
        expect(normalizeSessionHandoffTargetPathForLocalMachine({
            requestedTargetPath: '/Users/leeroy/.piggercode/wsrepl-qa-fixtures/large-repo',
            homeDir: '/home/leeroy.guest',
        })).toBe('/home/leeroy.guest/.piggercode/wsrepl-qa-fixtures/large-repo');
    });

    it('normalizeSessionHandoffTargetPathForLocalMachine rebases /Users/<user>/ paths onto the local home', () => {
        expect(normalizeSessionHandoffTargetPathForLocalMachine({
            requestedTargetPath: '/Users/alice/projects/demo',
            homeDir: '/home/guest',
        })).toBe('/home/guest/projects/demo');
    });

    it('normalizeSessionHandoffTargetPathForLocalMachine leaves paths already rooted under the local home unchanged', () => {
        const homeDir = '/Users/leeroy/Documents/Development/happier/dev/.project/logs/e2e/run/cli-home-target';
        const requestedTargetPath = `${homeDir}/workspace`;

        expect(normalizeSessionHandoffTargetPathForLocalMachine({
            requestedTargetPath,
            homeDir,
        })).toBe(requestedTargetPath);
    });

    it('resolveSessionHandoffLocalHomeDir prefers the activeServerDir /.piggercode/ prefix over os homedir', () => {
        expect(resolveSessionHandoffLocalHomeDir({
            activeServerDir: '/home/leeroy.guest/.piggercode/wsrepl-qa/servers/stack_wsrepl__id_default',
            fallbackHomeDir: '/Users/leeroy',
        })).toBe('/home/leeroy.guest');
    });

    it('resolveSessionHandoffLocalHomeDir prefers the activeServerDir \\.piggercode\\ prefix over os homedir on Windows', () => {
        expect(resolveSessionHandoffLocalHomeDir({
            activeServerDir: 'C:\\Users\\leeroy.guest\\.piggercode\\wsrepl-qa\\servers\\stack_wsrepl__id_default',
            fallbackHomeDir: 'C:\\Users\\leeroy\\',
        })).toBe('C:\\Users\\leeroy.guest');
    });
});
