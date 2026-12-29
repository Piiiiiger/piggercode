import type { Machine } from '@/sync/domains/state/storageTypes';
import { type MachineCollection } from '@/sync/domains/machines/identity/machineCollection';
import { resolveSessionRpcTarget } from '@/sync/domains/machines/identity/resolveSessionMachineTargets';

export function resolveSessionMachineRpcTarget(input: Readonly<{
    sessionId: string;
    sessionActive?: boolean | null;
    sessionMachineId?: string | null;
    sessionPath?: string | null;
    projectMachineId?: string | null;
    projectPath?: string | null;
    machines: MachineCollection<Machine>;
}>): { machineId: string; basePath: string } | null {
    const target = resolveSessionRpcTarget({
        sessionActive: input.sessionActive,
        sessionMachineId: input.sessionMachineId,
        sessionPath: input.sessionPath,
        projectMachineId: input.projectMachineId,
        projectPath: input.projectPath,
        machines: input.machines,
    });
    return target ? { machineId: target.machineId, basePath: target.basePath } : null;
}
