import { describe, it, expect } from 'vitest';

import { applySettings, settingsDefaults, settingsParse } from './settings';
import { buildMachineTerminalSettingsPatch, resolveTerminalSpawnOptions, usesCustomTmux } from './terminalSettings';

describe('resolveTerminalSpawnOptions', () => {
    it('returns null when tmux is disabled', () => {
        const settings: any = {
            ...settingsDefaults,
            sessionUseTmux: false,
        };
        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toBeNull();
    });

    it('returns tmux spawn options when enabled', () => {
        const settings: any = {
            ...settingsDefaults,
            sessionUseTmux: true,
            sessionTmuxSessionName: 'happy',
            sessionTmuxIsolated: true,
            sessionTmuxTmpDir: null,
            sessionTmuxByMachineId: {},
        };

        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toEqual({
            mode: 'tmux',
            tmux: {
                sessionName: 'happy',
                isolated: true,
                tmpDir: null,
            },
        });
    });

    it('allows blank session name to use current/most recent tmux session', () => {
        const settings: any = {
            ...settingsDefaults,
            sessionUseTmux: true,
            sessionTmuxSessionName: '   ',
            sessionTmuxIsolated: true,
            sessionTmuxTmpDir: null,
            sessionTmuxByMachineId: {},
        };

        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })?.tmux.sessionName).toBe('');
    });

    it('supports per-machine overrides when enabled', () => {
        const settings: any = {
            ...settingsDefaults,
            sessionUseTmux: true,
            sessionTmuxSessionName: 'happy',
            sessionTmuxIsolated: true,
            sessionTmuxTmpDir: null,
            sessionTmuxByMachineId: {
                m1: {
                    useTmux: true,
                    sessionName: 'dev',
                    isolated: false,
                    tmpDir: '/tmp/tmux',
                },
            },
        };

        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toEqual({
            mode: 'tmux',
            tmux: {
                sessionName: 'dev',
                isolated: false,
                tmpDir: '/tmp/tmux',
            },
        });
    });

    it('opens sessions in PiggerCode’s own tmux where an earlier version stored Zellij or Herdr', () => {
        for (const host of ['zellij', 'herdr'] as const) {
            const settings = settingsParse({ sessionTerminalHost: host, sessionUseTmux: false });
            expect(usesCustomTmux({ settings, machineId: null })).toBe(false);
            expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toBeNull();
        }
        // A machine's own choice of one of them was stored with `useTmux: false` beside it.
        const machineChoice = settingsParse({
            sessionTerminalHost: 'tmux',
            sessionUseTmux: true,
            sessionTerminalHostByMachineId: { m1: 'herdr' },
            sessionTmuxByMachineId: { m1: { useTmux: false, sessionName: 'happy', isolated: true, tmpDir: null } },
        });
        expect(resolveTerminalSpawnOptions({ settings: machineChoice, machineId: 'm1' })).toBeNull();
        expect(resolveTerminalSpawnOptions({ settings: machineChoice, machineId: 'm2' })?.mode).toBe('tmux');
    });

    it('stores a machine’s own choice, keeping its tmux details and the other machines', () => {
        const original = settingsParse({ sessionTerminalHost: 'none', sessionTmuxByMachineId: {
            a: { useTmux: true, sessionName: '', isolated: false, tmpDir: '/tmp/a' },
            b: { useTmux: true, sessionName: 'b', isolated: true, tmpDir: null },
        } });
        const managed = applySettings(original, buildMachineTerminalSettingsPatch({ settings: original, machineId: 'a', customTmux: false }));
        expect(managed.sessionTmuxByMachineId.a).toEqual({ useTmux: false, sessionName: '', isolated: false, tmpDir: '/tmp/a' });
        expect(resolveTerminalSpawnOptions({ settings: managed, machineId: 'a' })).toBeNull();
        const custom = applySettings(managed, buildMachineTerminalSettingsPatch({ settings: managed, machineId: 'a', customTmux: true }));
        expect(resolveTerminalSpawnOptions({ settings: custom, machineId: 'a' })).toEqual({ mode: 'tmux', tmux: { sessionName: '', isolated: false, tmpDir: '/tmp/a' } });
        expect(custom.sessionTmuxByMachineId.b).toBe(original.sessionTmuxByMachineId.b);
        const inherited = applySettings(custom, buildMachineTerminalSettingsPatch({ settings: custom, machineId: 'a', customTmux: null }));
        expect(inherited.sessionTmuxByMachineId.a).toBeUndefined();
        expect(resolveTerminalSpawnOptions({ settings: inherited, machineId: 'a' })).toBeNull();
    });

    it('starts a machine’s own choice with the account’s tmux details', () => {
        const settings = settingsParse({ sessionTmuxSessionName: 'work', sessionTmuxIsolated: false, sessionTmuxTmpDir: '/tmp/work' });
        expect(buildMachineTerminalSettingsPatch({ settings, machineId: 'a', customTmux: true }).sessionTmuxByMachineId).toEqual({
            a: { useTmux: true, sessionName: 'work', isolated: false, tmpDir: '/tmp/work' },
        });
    });

    it('follows the older on/off setting only until a choice was stored', () => {
        expect(usesCustomTmux({ settings: settingsParse({ sessionUseTmux: true }), machineId: null })).toBe(true);
        expect(usesCustomTmux({ settings: settingsParse({ sessionTerminalHost: 'none', sessionUseTmux: true }), machineId: null })).toBe(false);
        expect(usesCustomTmux({ settings: settingsParse({ sessionTerminalHost: 'tmux', sessionUseTmux: false }), machineId: null })).toBe(true);
    });
});
