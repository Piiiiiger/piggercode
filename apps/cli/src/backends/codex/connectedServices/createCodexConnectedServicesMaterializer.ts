import { join } from 'node:path';
import { AGENTS_CORE, readSessionMetadataRuntimeDescriptor } from '@piggercode/agents';

import type { ConnectedServicesProviderMaterializer } from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import { materializeCodexConnectedServiceAuth } from './materializeCodexConnectedServiceAuth';
import { resolveConnectedServiceHomesDir, resolveConnectedServiceSelectionHomeDir } from '@/daemon/connectedServices/homes/resolveConnectedServiceHomeDir';
import { resolveConnectedServicePreviousStateRoot } from '@/daemon/connectedServices/materialize/resolveConnectedServicePreviousStateRoot';

/** Every account Codex can run on, a subscription or an API key, gets a Codex home of its own that holds its login. */
export function createCodexConnectedServicesMaterializer(): ConnectedServicesProviderMaterializer {
  return async (params) => {
    const record = AGENTS_CORE.codex.connectedServices.supportedServiceIds
      .map((serviceId) => params.recordsByServiceId.get(serviceId))
      .find((candidate) => candidate !== undefined);
    if (!record) return null;
    const { serviceId } = record;

    const selection = params.selectionsByServiceId?.get(serviceId);
    const validateGroupMutationCurrentness = params.validateGroupMutationCurrentness;
    const previousDescriptor = readSessionMetadataRuntimeDescriptor(params.existingSessionMetadata, 'codex');
    const managedRoots = [
      resolveConnectedServiceHomesDir(params),
      // The common owner supplies only the previous session/run root, not an ambient home.
      ...(params.previousMaterializedRoot ? [params.previousMaterializedRoot] : []),
    ];
    const previousCodexHome = params.materializationPurpose === 'probe'
      ? null
      : await resolveConnectedServicePreviousStateRoot({
          previousRoot: previousDescriptor?.home === 'connectedService' ? previousDescriptor.homePath : null,
          managedRoots,
        }) ?? await resolveConnectedServicePreviousStateRoot({
          previousRoot: params.previousMaterializedRoot ? join(params.previousMaterializedRoot, 'codex-home') : null,
          managedRoots,
        });
    const rootDir = params.materializationPurpose !== 'probe'
      ? resolveConnectedServiceSelectionHomeDir({
          activeServerDir: params.activeServerDir,
          serviceId,
          agentId: 'codex',
          fallbackProfileId: record.profileId,
          selection,
        })
      : params.rootDir;
    const write = () => materializeCodexConnectedServiceAuth({
      rootDir,
      activeServerDir: params.activeServerDir,
      vendorResumeId: params.vendorResumeId,
      previousCodexHome,
      record,
      accountSettings: params.accountSettings ?? null,
      processEnv: params.processEnv ?? process.env,
      sessionStateMode: params.sessionStateMode,
      ...(params.materializationPurpose === 'probe' ? { withoutRefreshToken: true } : {}),
      validateCurrentBeforeMutation: selection?.kind === 'group' && validateGroupMutationCurrentness
        ? () => validateGroupMutationCurrentness({
            serviceId,
            groupId: selection.groupId,
            profileId: selection.activeProfileId,
            generation: selection.generation,
            credentialRevision: selection.credentialRevision ?? null,
          })
        : undefined,
    });
    const materialized = await (params.writeArtifacts ? params.writeArtifacts(write) : write());

    return {
      env: materialized.env,
      targetMaterializedRoot: materialized.targetMaterializedRoot,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      ...(materialized.diagnostics && materialized.diagnostics.length > 0
        ? { diagnostics: materialized.diagnostics }
        : {}),
    };
  };
}
