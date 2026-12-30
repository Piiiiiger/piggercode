import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CODEX_ACP_DEP_ID } from '@piggercode/protocol/installables';
import { flushHookEffects, renderSettingsView } from '@/dev/testkit';
import type { InstallableDepInstallerProps } from './InstallableDepInstaller';
import { installMachineComponentCommonModuleMocks } from './machineComponentTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const alertMock = vi.fn();
type MachineCapabilitiesInvokeMock = typeof import('@/sync/ops/capabilities').machineCapabilitiesInvoke;

const machineCapabilitiesInvokeMock = vi.fn<MachineCapabilitiesInvokeMock>(
    async (_machineId: string, _request: unknown, _options: unknown) => ({ supported: false, reason: 'not-supported' }),
);

installMachineComponentCommonModuleMocks({
    icons: () => ({
        Ionicons: 'Ionicons',
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                alert: alertMock,
            },
        }).module;
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            ActivityIndicator: 'ActivityIndicator',
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    textSecondary: '#999999',
                },
            },
        });
    },
});

vi.mock('@/sync/ops/capabilities', () => ({
    machineCapabilitiesInvoke: machineCapabilitiesInvokeMock,
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children }: any) => React.createElement('ItemGroup', null, children),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: any) => React.createElement('Item', props),
}));

const installLabels = {
    install: 'Install now',
    update: 'Update now',
    reinstall: 'Reinstall now',
} as const;

const installModal = {
    installTitle: 'Install dependency',
    updateTitle: 'Update dependency',
    reinstallTitle: 'Reinstall dependency',
    description: 'Confirm install',
} as const;

const baseInstallerProps = {
    machineId: 'machine-1',
    serverId: 'server-b',
    enabled: true,
    groupTitle: 'Dependencies',
    depId: CODEX_ACP_DEP_ID,
    depTitle: 'Codex ACP',
    depIconName: 'wrench',
    depStatus: null,
    detectResult: { ok: true, checkedAt: 1, data: null },
    capabilitiesStatus: 'loaded',
    installLabels,
    installModal,
    refreshStatus: () => {},
} satisfies Omit<InstallableDepInstallerProps, 'refreshLatestVersion' | 'extraItems'>;

async function renderInstaller(
    overrides: Partial<Pick<InstallableDepInstallerProps, 'depStatus' | 'detectResult' | 'capabilitiesStatus' | 'refreshStatus' | 'refreshLatestVersion' | 'extraItems'>> = {},
) {
    const { InstallableDepInstaller } = await import('./InstallableDepInstaller');

    return renderSettingsView(
        <InstallableDepInstaller
            {...baseInstallerProps}
            {...overrides}
        />,
    );
}

describe('InstallableDepInstaller', () => {
    beforeEach(() => {
        alertMock.mockReset();
        machineCapabilitiesInvokeMock.mockReset();
        machineCapabilitiesInvokeMock.mockResolvedValue({
            supported: true,
            response: { ok: true, result: {} },
        });
    });

    afterEach(() => {
        return flushHookEffects({ cycles: 1 });
    });

    it.each([
        ['a missing program', false, 'deps.ui.notInstalled'],
        ['an installed program', true, 'deps.ui.installed'],
    ] as const)('shows %s and its install log, and lets users refresh it', async (_case, installed, subtitle) => {
        const refreshStatus = vi.fn();
        const depStatus = {
            installed,
            installedVersion: null,
            sourceKind: 'github_release_binary',
            lastInstallLogPath: '/runtime/install.log',
        };
        const screen = await renderInstaller({ depStatus, refreshStatus });

        expect(screen.findRowByTitle(baseInstallerProps.depTitle)?.props.subtitle).toBe(subtitle);
        expect(screen.findRowByTitle(installed ? installLabels.reinstall : installLabels.install)?.props.disabled).toBe(false);
        expect(screen.findRowByTitle('deps.ui.lastInstallLog')?.props.subtitle).toBe('/runtime/install.log');

        await act(async () => {
            screen.pressRowByTitle(baseInstallerProps.depTitle);
        });
        expect(refreshStatus).toHaveBeenCalled();
        expect(machineCapabilitiesInvokeMock).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('disables installation when the selected CLI did not return the installable capability', async () => {
        const screen = await renderInstaller({ detectResult: null });

        expect(screen.findRowByTitle(baseInstallerProps.depTitle)?.props.subtitle).toBe('deps.ui.notAvailableUpdateCli');
        expect(screen.findRowByTitle(installLabels.install)?.props.disabled).toBe(true);

        await act(async () => {
            screen.pressRowByTitle(installLabels.install);
        });
        expect(machineCapabilitiesInvokeMock).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('routes install invocation through the provided serverId', async () => {
        const screen = await renderInstaller({
            depStatus: {
                installed: false,
                installedVersion: null,
                sourceKind: 'github_release_binary',
                lastInstallLogPath: null,
            },
        });

        await act(async () => {
            screen.pressRowByTitle(installLabels.install);
        });

        const confirmButtons = alertMock.mock.calls.find(
            (call) => call[0] === installModal.installTitle && Array.isArray(call[2]),
        )?.[2];
        if (!Array.isArray(confirmButtons) || typeof confirmButtons[1]?.onPress !== 'function') {
            throw new Error('Expected confirmation buttons with install callback');
        }

        await act(async () => {
            await confirmButtons[1].onPress();
        });
        await flushHookEffects({ cycles: 1 });

        expect(machineCapabilitiesInvokeMock).toHaveBeenCalledWith(
            'machine-1',
            expect.objectContaining({ id: CODEX_ACP_DEP_ID, method: 'install' }),
            expect.objectContaining({ timeoutMs: 5 * 60_000, serverId: 'server-b' }),
        );

        await screen.unmount();
    });

    it('invokes installs without install-spec params', async () => {
        const screen = await renderInstaller({
            depStatus: {
                installed: false,
                installedVersion: null,
                sourceKind: 'github_release_binary',
                lastInstallLogPath: null,
            },
        });

        const installAction = screen.findRowByTitle(installLabels.install);
        if (!installAction) {
            throw new Error('Expected install action item');
        }
        await act(async () => {
            screen.pressRowByTitle(installLabels.install);
        });

        const confirmButtons = alertMock.mock.calls.find((call) => Array.isArray(call[2]))?.[2];
        if (!Array.isArray(confirmButtons) || typeof confirmButtons[1]?.onPress !== 'function') {
            throw new Error('Expected confirmation buttons with install callback');
        }

        await act(async () => {
            await confirmButtons[1].onPress();
        });
        await flushHookEffects({ cycles: 1 });

        const lastCall = machineCapabilitiesInvokeMock.mock.calls.at(-1);
        expect(lastCall).toBeTruthy();
        expect(lastCall?.[0]).toBe('machine-1');
        expect(lastCall?.[2]).toMatchObject({ timeoutMs: 5 * 60_000, serverId: 'server-b' });

        const request = lastCall?.[1] as Record<string, unknown> | undefined;
        expect(request).toMatchObject({ id: CODEX_ACP_DEP_ID, method: 'install' });
        expect(request).not.toHaveProperty('params');

        await screen.unmount();
    });

    it('disables install actions when machine capability invocation is unavailable', async () => {
        const screen = await renderInstaller({
            capabilitiesStatus: 'not-supported',
            depStatus: {
                installed: false,
                installedVersion: null,
                sourceKind: 'github_release_binary',
                lastInstallLogPath: null,
            },
        });

        const installAction = screen.findRowByTitle(installLabels.install);
        expect(installAction?.props.disabled).toBe(true);

        await act(async () => {
            screen.pressRowByTitle(installLabels.install);
        });

        expect(alertMock).not.toHaveBeenCalled();
        expect(machineCapabilitiesInvokeMock).not.toHaveBeenCalled();

        await screen.unmount();
    });
});
