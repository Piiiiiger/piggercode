import * as React from 'react';

import type { ProjectMapAgentId, ProjectMapGenerationV1 } from '@piggercode/protocol';

import { askForProjectMapGeneration, type ProjectMapGenerationRequest } from '@/sync/ops/projectMapGeneration';
import { resolveActiveLanguage } from '@/text';

import { useProjectMapController } from './projectMapContext';

const LOOK_AGAIN_AFTER_MS = 2_000;

/**
 * Why nothing can be said, or nothing happened: one that was under way is not known there any more, the computer
 * does not take the request (see `askForProjectMapGeneration`), or it does not answer.
 */
export type ProjectMapGenerationTrouble = 'interrupted' | 'notTaken' | 'unanswered';

type Heard = Readonly<{
    generation: ProjectMapGenerationV1 | null;
    /** This device's time when that was so. */
    atMs: number;
    trouble: ProjectMapGenerationTrouble | null;
}>;

export const isProjectMapUnderWay = (generation: ProjectMapGenerationV1 | null): generation is ProjectMapGenerationV1 => (
    generation?.state === 'running' || generation?.state === 'stopping'
);

/**
 * The generation of the open project's map. It runs on the project's computer, whoever looks: this asks how it
 * stands while `isLookedAt`, and has the file read again once there should be a map. `heard` is null until the first
 * answer. A change of `computerState` (it went, came back or was updated) has it ask again.
 */
export function useProjectMapGeneration(isLookedAt: boolean, computerState: string): Readonly<{
    heard: Heard | null;
    start: (agentId: ProjectMapAgentId) => Promise<void>;
    stop: () => Promise<void>;
}> {
    const controller = useProjectMapController();
    const [heard, setHeard] = React.useState<Heard | null>(null);
    const last = React.useRef(heard);

    // One request at a time, so that each answer is newer than the one before.
    const line = React.useRef<Promise<void>>(Promise.resolve());
    const ask = React.useCallback((request: ProjectMapGenerationRequest): Promise<void> => {
        const answered = async () => {
            const answer = await askForProjectMapGeneration(controller.target, request);
            const before = last.current;
            let next: Heard;
            if (answer.kind === 'ok') {
                const { generation } = answer;
                const isGone = generation === null && before !== null
                    && (isProjectMapUnderWay(before.generation) || before.trouble === 'interrupted');
                // Before anything is said of it: once there is a map, that is what is shown.
                if (isGone || generation?.state === 'done' || generation?.errorCode === 'map_exists') await controller.reread();
                next = { generation, atMs: Date.now(), trouble: isGone ? 'interrupted' : null };
            } else {
                next = { generation: before?.generation ?? null, atMs: before?.atMs ?? 0, trouble: answer.kind };
            }
            last.current = next;
            setHeard(next);
        };
        line.current = line.current.then(answered);
        return line.current;
    }, [controller]);

    // While one is under way, and while it is not known whether one is.
    const keepsLooking = heard !== null && (isProjectMapUnderWay(heard.generation) || heard.trouble === 'unanswered');
    React.useEffect(() => {
        if (!isLookedAt) return undefined;
        let isOver = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const look = async () => {
            await ask({ kind: 'get' });
            if (keepsLooking && !isOver) timer = setTimeout(() => { void look(); }, LOOK_AGAIN_AFTER_MS);
        };
        void look();
        return () => {
            isOver = true;
            clearTimeout(timer);
        };
    }, [ask, computerState, isLookedAt, keepsLooking]);

    const start = React.useCallback((agentId: ProjectMapAgentId) => (
        ask({ kind: 'start', agentId, language: resolveActiveLanguage() })
    ), [ask]);
    const generationId = heard?.generation?.generationId;
    const stop = React.useCallback(async () => {
        if (generationId) await ask({ kind: 'stop', generationId });
    }, [ask, generationId]);
    return { heard, start, stop };
}
