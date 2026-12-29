import type { WorkspaceReplicationJobRecord } from './jobs/workspaceReplicationJobStore';
import type { WorkspaceReplicationDirectionScope } from './relationships/relationshipScope';
import type { WorkspaceReplicationSourceOffer } from './transport/createWorkspaceReplicationSourceOffer';

import type {
    WorkspaceReplicationCreateSourceOfferInput,
    WorkspaceReplicationPlanResult,
    WorkspaceReplicationStartJobFromOfferInput,
    WorkspaceReplicationStartJobFromOfferResult,
} from './workspaceReplicationTypes';

export type WorkspaceReplicationEngine = Readonly<{
    activeServerDir: string;
    localMachineId: string;

    plan: (input: Readonly<{
        scope: WorkspaceReplicationDirectionScope;
        sourceManifest: WorkspaceReplicationPlanResult['sourceManifest'];
        targetWorkspaceRoot: string;
    }>) => Promise<WorkspaceReplicationPlanResult>;

    createSourceOffer: (
        input: WorkspaceReplicationCreateSourceOfferInput | WorkspaceReplicationDirectionScope,
    ) => Promise<WorkspaceReplicationSourceOffer>;

    startJobFromOffer: (input: WorkspaceReplicationStartJobFromOfferInput) => Promise<WorkspaceReplicationStartJobFromOfferResult>;

    getJobStatus: (jobId: string) => Promise<WorkspaceReplicationJobRecord>;
    abortJob: (jobId: string) => Promise<WorkspaceReplicationJobRecord>;
}>;
