import { describe, expect, it } from 'vitest';

import { readRememberedEngineSelection, upsertRememberedEngineSelection } from './rememberedEngineSelections';

describe('rememberedEngineSelections opaque identifiers', () => {
    const target = { kind: 'builtInAgent', agentId: 'codex' } as const;

    it.each(['default', null] as const)('round-trips native mode %s independently from the default model', (acpSessionModeId) => {
        const stored = upsertRememberedEngineSelection({
            selectionsByScope: {},
            serverId: null,
            backendTarget: target,
            selection: { modelId: 'default', acpSessionModeId },
            updatedAt: 1,
        });

        expect(readRememberedEngineSelection({
            enabled: true,
            selectionsByScope: stored,
            serverId: null,
            backendTarget: target,
        })).toMatchObject({ modelId: null, acpSessionModeId });
    });

    it('leaves the remembered model alone when a selection names none', () => {
        const remember = (selectionsByScope: unknown, selection: Parameters<typeof upsertRememberedEngineSelection>[0]['selection']) => (
            upsertRememberedEngineSelection({ selectionsByScope, serverId: null, backendTarget: target, selection, updatedAt: 1 })
        );
        const read = (selectionsByScope: unknown) => readRememberedEngineSelection({
            enabled: true, selectionsByScope, serverId: null, backendTarget: target,
        });

        const stored = remember({}, { modelId: 'model-a', acpSessionModeId: 'plan' });
        expect(read(remember(stored, { acpSessionModeId: 'default' }))).toMatchObject({ modelId: 'model-a', acpSessionModeId: 'default' });
        expect(read(remember(stored, { modelId: null }))).toMatchObject({ modelId: null });
        expect(read(remember({}, { acpSessionModeId: 'plan' }))).toMatchObject({ modelId: null, acpSessionModeId: 'plan' });
    });

    it('preserves exact nonblank model and mode identifiers', () => {
        const stored = upsertRememberedEngineSelection({
            selectionsByScope: {},
            serverId: null,
            backendTarget: target,
            selection: { modelId: ' model-a ', acpSessionModeId: ' plan ' },
            updatedAt: 1,
        });

        expect(readRememberedEngineSelection({
            enabled: true,
            selectionsByScope: stored,
            serverId: null,
            backendTarget: target,
        })).toMatchObject({ modelId: ' model-a ', acpSessionModeId: ' plan ' });
    });
});
