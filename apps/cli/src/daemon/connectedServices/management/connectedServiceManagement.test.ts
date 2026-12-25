import { readFailureReason } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import { ConnectedServiceManagementAuthority, connectedServiceManagementDeniedError } from './connectedServiceManagement';
import type { ManagementMachines } from './readManagementMachines';

function settingsManagedBy(managingMachineId: string | null, poolsPaused = false) {
  return { connectedServicesManagementV1: { v: 1, managingMachineId, poolsPaused } };
}

describe('ConnectedServiceManagementAuthority', () => {
  it('lets only the managing machine act on subscription logins, and only after the relay confirmed it', () => {
    let settings: unknown = settingsManagedBy('vm');
    const vm = new ConnectedServiceManagementAuthority({ machineId: () => 'vm', readSettings: () => settings });
    const mac = new ConnectedServiceManagementAuthority({ machineId: () => 'mac', readSettings: () => settings });

    // Nothing is confirmed before a settings read on the current connection.
    expect(vm.decide('openai-codex', 'refresh')).toEqual({ allowed: false, reason: 'settings_unconfirmed', managingMachineId: null });
    vm.confirmSettingsRead(vm.beginConnection());
    mac.confirmSettingsRead(mac.beginConnection());

    for (const operation of ['refresh', 'usage', 'launch'] as const) {
      expect(vm.decide('openai-codex', operation)).toEqual({ allowed: true });
      expect(vm.decide('claude-subscription', operation)).toEqual({ allowed: true });
      expect(mac.decide('openai-codex', operation)).toEqual({ allowed: false, reason: 'not_managing_machine', managingMachineId: 'vm' });
    }
    // API keys and tokens of other services are never restricted.
    expect(mac.decide('openai', 'launch')).toEqual({ allowed: true });

    settings = settingsManagedBy(null);
    expect(vm.decide('openai-codex', 'usage')).toEqual({ allowed: false, reason: 'no_managing_machine', managingMachineId: null });

    settings = settingsManagedBy('vm', true);
    expect(vm.decide('openai-codex', 'launch')).toEqual({ allowed: false, reason: 'pools_paused', managingMachineId: 'vm' });
    expect(vm.decide('openai-codex', 'refresh')).toEqual({ allowed: true });
  });

  it('refuses again after a reconnect until settings are read on the new connection', () => {
    const authority = new ConnectedServiceManagementAuthority({ machineId: () => 'vm', readSettings: () => settingsManagedBy('vm') });
    const first = authority.beginConnection();
    authority.confirmSettingsRead(first);
    expect(authority.decide('openai-codex', 'refresh')).toEqual({ allowed: true });

    const second = authority.beginConnection();
    expect(authority.decide('openai-codex', 'refresh')).toEqual({ allowed: false, reason: 'settings_unconfirmed', managingMachineId: null });
    // A read that completes for an older connection does not confirm the current one.
    expect(authority.confirmSettingsRead(first)).toBe(false);
    expect(authority.decide('openai-codex', 'refresh').allowed).toBe(false);
    expect(authority.confirmSettingsRead(second)).toBe(true);
    expect(authority.decide('openai-codex', 'refresh')).toEqual({ allowed: true });
  });

  it('confirms from a relay read on connect and retries a failed read after the backoff', async () => {
    let nowMs = 0;
    const reads: Array<{ resolve: (value: ManagementMachines) => void; reject: (error: Error) => void }> = [];
    const authority = new ConnectedServiceManagementAuthority({
      machineId: () => 'vm',
      readSettings: () => settingsManagedBy('vm'),
      readSettingsFromRelay: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
      retryDelayMs: () => 30_000,
      now: () => nowMs,
    });
    const settle = async (outcome: ManagementMachines | Error) => {
      const read = reads.shift();
      if (outcome instanceof Error) read?.reject(outcome);
      else read?.resolve(outcome);
      await new Promise((resolve) => setImmediate(resolve));
    };

    authority.beginConnection();
    expect(reads).toHaveLength(1);
    expect(authority.decide('openai-codex', 'usage').allowed).toBe(false);
    expect(reads).toHaveLength(1); // one read in flight at a time

    await settle(new Error('relay unreachable'));
    expect(authority.decide('openai-codex', 'usage').allowed).toBe(false);
    expect(reads).toHaveLength(0); // waits for the backoff
    nowMs = 30_000;
    expect(authority.decide('openai-codex', 'usage').allowed).toBe(false);
    expect(reads).toHaveLength(1);

    await settle({ outdatedMachines: [], thisMachineInUse: true });
    expect(authority.decide('openai-codex', 'usage')).toEqual({ allowed: true });
  });

  it('decides a launch on settings read for it before the first relay connection: a command may have just started the daemon', async () => {
    let relayReachable = true;
    const authority = new ConnectedServiceManagementAuthority({
      machineId: () => 'vm',
      readSettings: () => settingsManagedBy('vm'),
      readSettingsFromRelay: async () => {
        if (!relayReachable) throw new Error('relay unreachable');
        return { outdatedMachines: [], thisMachineInUse: true };
      },
    });

    await expect(authority.decideLaunch('openai-codex')).resolves.toEqual({ allowed: true });

    relayReachable = false;
    await expect(authority.decideLaunch('openai-codex'))
      .resolves.toEqual({ allowed: false, reason: 'settings_unconfirmed', managingMachineId: null });
  });

  it('uses no login before the first relay connection on a machine that the relay does not list as in use', async () => {
    let managedBy: string | null = 'vm';
    let thisMachineInUse = true;
    const authority = new ConnectedServiceManagementAuthority({
      machineId: () => 'vm',
      readSettings: () => settingsManagedBy(managedBy),
      readSettingsFromRelay: async () => ({ outdatedMachines: [], thisMachineInUse }),
    });
    await expect(authority.decideLaunch('openai-codex')).resolves.toEqual({ allowed: true });
    expect(authority.decide('openai-codex', 'refresh')).toEqual({ allowed: true });

    // Removed from the account: the settings still name it, and its registration gives it another id.
    thisMachineInUse = false;
    await expect(authority.decideLaunch('openai-codex'))
      .resolves.toEqual({ allowed: false, reason: 'settings_unconfirmed', managingMachineId: null });
    expect(authority.decide('openai-codex', 'refresh')).toMatchObject({ allowed: false, reason: 'settings_unconfirmed' });
    expect(authority.decide('openai-codex', 'usage')).toMatchObject({ allowed: false, reason: 'settings_unconfirmed' });

    // A new machine that has not registered yet is told what is really missing.
    managedBy = null;
    await expect(authority.decideLaunch('openai-codex'))
      .resolves.toEqual({ allowed: false, reason: 'no_managing_machine', managingMachineId: null });
    managedBy = 'mac';
    await expect(authority.decideLaunch('openai-codex'))
      .resolves.toEqual({ allowed: false, reason: 'not_managing_machine', managingMachineId: 'mac' });
  });

  it('reads again for a launch whose machine list is older than the one that no longer has this machine in use', async () => {
    const reads: Array<(thisMachineInUse: boolean) => void> = [];
    const authority = new ConnectedServiceManagementAuthority({
      machineId: () => 'vm',
      readSettings: () => settingsManagedBy('vm'),
      readSettingsFromRelay: () => new Promise((resolve) => {
        reads.push((thisMachineInUse) => resolve({ outdatedMachines: [], thisMachineInUse }));
      }),
    });
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    // Two launches before the first relay connection; the machine is removed between their reads.
    const first = authority.decideLaunch('openai-codex');
    const second = authority.decideLaunch('openai-codex');
    reads.pop()?.(false);
    await expect(second).resolves.toMatchObject({ allowed: false, reason: 'settings_unconfirmed' });
    reads.pop()?.(true);
    await settle();
    expect(authority.decide('openai-codex', 'refresh')).toMatchObject({ allowed: false, reason: 'settings_unconfirmed' });

    reads.pop()?.(false);
    await expect(first).resolves.toMatchObject({ allowed: false, reason: 'settings_unconfirmed' });
  });

  it('reads the settings of a launch again when a relay connection begins meanwhile', async () => {
    let managedBy = 'mac';
    const reads: Array<() => void> = [];
    const authority = new ConnectedServiceManagementAuthority({
      machineId: () => 'vm',
      readSettings: () => settingsManagedBy(managedBy),
      readSettingsFromRelay: () => new Promise((resolve) => {
        reads.push(() => resolve({ outdatedMachines: [], thisMachineInUse: true }));
      }),
    });
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    const launch = authority.decideLaunch('openai-codex');
    authority.beginConnection();
    const [readOfTheLaunch, readOfTheConnection] = reads.splice(0);
    readOfTheLaunch!();
    await settle();
    expect(reads).toHaveLength(1);

    managedBy = 'vm';
    readOfTheConnection!();
    reads.shift()!();
    await expect(launch).resolves.toEqual({ allowed: true });
  });

  it('refuses launches, but not refresh or usage, while a known machine runs an older CLI', async () => {
    let nowMs = 0;
    const reads: Array<(value: ManagementMachines) => void> = [];
    const authority = new ConnectedServiceManagementAuthority({
      machineId: () => 'vm',
      readSettings: () => settingsManagedBy('vm'),
      readSettingsFromRelay: () => new Promise((resolve) => reads.push(resolve)),
      retryDelayMs: () => 30_000,
      now: () => nowMs,
    });
    authority.beginConnection();
    reads.shift()?.({ outdatedMachines: ['old-laptop'], thisMachineInUse: true });
    await new Promise((resolve) => setImmediate(resolve));

    expect(authority.decide('openai-codex', 'refresh')).toEqual({ allowed: true });
    expect(authority.decide('openai-codex', 'usage')).toEqual({ allowed: true });
    const refusal = authority.decide('openai-codex', 'launch');
    expect(refusal).toEqual({
      allowed: false, reason: 'outdated_machines', managingMachineId: 'vm', outdatedMachines: ['old-laptop'],
    });
    // The app says it in its own language, with the machines to update.
    if (refusal.allowed) throw new Error('expected a refusal');
    expect(readFailureReason(connectedServiceManagementDeniedError('openai-codex', refusal))).toEqual({
      code: 'subscription_machines_outdated', params: { machines: 'old-laptop' },
    });

    // Once that machine is updated, the next read (after the backoff) lets launches through.
    nowMs = 30_000;
    authority.decide('openai-codex', 'launch');
    expect(reads).toHaveLength(1);
    reads.shift()?.({ outdatedMachines: [], thisMachineInUse: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(authority.decide('openai-codex', 'launch')).toEqual({ allowed: true });
  });

  it('does no subscription-login work while the daemon runs without its refresh owner', async () => {
    let refreshOwnerRunning = false;
    const authority = new ConnectedServiceManagementAuthority({
      machineId: () => 'vm',
      readSettings: () => ({ connectedServicesManagementV1: { v: 1, managingMachineId: 'vm', poolsPaused: false } }),
      refreshOwnerRunning: () => refreshOwnerRunning,
    });
    authority.confirmSettingsRead(authority.beginConnection());
    // A terminal reattached after a restart must not have its login renewed or its usage polled either:
    // no read-back would follow its rotations.
    await expect(authority.decideLaunch('openai-codex'))
      .resolves.toMatchObject({ allowed: false, reason: 'refresh_owner_unavailable' });
    expect(authority.decide('openai-codex', 'refresh')).toMatchObject({ allowed: false, reason: 'refresh_owner_unavailable' });
    expect(authority.decide('claude-subscription', 'usage')).toMatchObject({ allowed: false, reason: 'refresh_owner_unavailable' });
    // API keys are not subscription logins.
    expect(authority.decide('anthropic', 'usage')).toEqual({ allowed: true });
    refreshOwnerRunning = true;
    await expect(authority.decideLaunch('openai-codex')).resolves.toEqual({ allowed: true });
    expect(authority.decide('claude-subscription', 'usage')).toEqual({ allowed: true });
  });

  it.each<[string, () => Promise<ManagementMachines>]>([
    ['cannot be read', async () => { throw new Error('relay unreachable'); }],
    ['does not have this machine in use', async () => ({ outdatedMachines: [], thisMachineInUse: false })],
  ])('names the missing refresh owner also while the relay %s', async (_case, readSettingsFromRelay) => {
    const authority = new ConnectedServiceManagementAuthority({
      machineId: () => 'vm',
      readSettings: () => settingsManagedBy('vm'),
      readSettingsFromRelay,
      refreshOwnerRunning: () => false,
    });

    await expect(authority.decideLaunch('openai-codex'))
      .resolves.toMatchObject({ allowed: false, reason: 'refresh_owner_unavailable' });
  });
});
