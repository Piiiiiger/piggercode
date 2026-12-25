import { describe, expect, it } from 'vitest';

import { resolveMetadataStringOverrideV1, resolvePermissionIntentFromSessionMetadata } from '@piggercode/agents';
import * as permissionModeFromMetadata from './permissionModeFromMetadata';

describe('resolvePermissionIntentFromMetadataSnapshot', () => {
  it('maps legacy ask to default', () => {
    const res = permissionModeFromMetadata.resolvePermissionIntentFromMetadataSnapshot({
      metadata: { permissionMode: 'ask', permissionModeUpdatedAt: 5 } as any,
    });
    expect(res).toEqual({ intent: 'default', updatedAt: 5 });
  });

  it('maps legacy bypassPermissions into yolo intent', () => {
    const res = permissionModeFromMetadata.resolvePermissionIntentFromMetadataSnapshot({
      metadata: { permissionMode: 'bypassPermissions', permissionModeUpdatedAt: 5 } as any,
    });
    expect(res).toEqual({ intent: 'yolo', updatedAt: 5 });
  });

  it('maps legacy acceptEdits into safe-yolo intent', () => {
    const res = permissionModeFromMetadata.resolvePermissionIntentFromMetadataSnapshot({
      metadata: { permissionMode: 'acceptEdits', permissionModeUpdatedAt: 5 } as any,
    });
    expect(res).toEqual({ intent: 'safe-yolo', updatedAt: 5 });
  });

  it('preserves plan intent', () => {
    const res = permissionModeFromMetadata.resolvePermissionIntentFromMetadataSnapshot({
      metadata: { permissionMode: 'plan', permissionModeUpdatedAt: 5 } as any,
    });
    expect(res).toEqual({ intent: 'plan', updatedAt: 5 });
  });
});

describe('@piggercode/agents session metadata helpers', () => {
  it('resolves nested override objects consistently', () => {
    expect(
      resolveMetadataStringOverrideV1(
        { modelOverrideV1: { v: 1, updatedAt: 12, modelId: 'gpt-5.2' } },
        'modelOverrideV1',
        'modelId',
      ),
    ).toEqual({ value: 'gpt-5.2', updatedAt: 12 });

    expect(
      resolveMetadataStringOverrideV1(
        { acpSessionModeOverrideV1: { v: 1, updatedAt: 13, modeId: 'plan' } },
        'acpSessionModeOverrideV1',
        'modeId',
      ),
    ).toEqual({ value: 'plan', updatedAt: 13 });
  });

  it('normalizes permission intents from session metadata', () => {
    expect(resolvePermissionIntentFromSessionMetadata({ permissionMode: 'ask', permissionModeUpdatedAt: 5 }))
      .toEqual({ intent: 'default', updatedAt: 5 });
    expect(resolvePermissionIntentFromSessionMetadata({ permissionMode: 'acceptEdits', permissionModeUpdatedAt: 6 }))
      .toEqual({ intent: 'safe-yolo', updatedAt: 6 });
  });
});
