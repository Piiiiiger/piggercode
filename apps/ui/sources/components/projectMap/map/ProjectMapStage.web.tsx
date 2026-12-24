import * as React from 'react';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import type { ProjectMapStageHandle, ProjectMapStageProps } from './projectMapStageTypes';

/** One box that scrolls both ways: two nested ones, as on a phone, would each take only one direction of a trackpad. */
export const ProjectMapStage = React.forwardRef<ProjectMapStageHandle, ProjectMapStageProps>(function ProjectMapStage(props, ref) {
    const { onDrawn, onPressEmpty } = props;
    const box = React.useRef<HTMLDivElement | null>(null);
    const reducedMotion = useReducedMotionPreference();

    React.useImperativeHandle(ref, () => ({
        reveal: (card) => (card as unknown as HTMLElement).scrollIntoView({
            block: 'nearest', inline: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth',
        }),
        centre: (card) => {
            const stage = box.current;
            if (!stage) return;
            const around = stage.getBoundingClientRect();
            const at = (card as unknown as HTMLElement).getBoundingClientRect();
            stage.scrollLeft += at.left + at.width / 2 - around.left - around.width / 2;
            stage.scrollTop += at.top + at.height / 2 - around.top - around.height / 2;
        },
    }), [reducedMotion]);

    const drawn = React.useRef(false);
    React.useLayoutEffect(() => {
        const stage = box.current;
        if (!stage || drawn.current) return;
        drawn.current = true;
        onDrawn(stage.scrollWidth <= stage.clientWidth && stage.scrollHeight <= stage.clientHeight);
    }, [onDrawn]);

    return (
        <div
            ref={box}
            data-testid="project-map-stage"
            onClick={(event) => {
                if (!(event.target as Element).closest('[role="treeitem"], [role="button"]')) onPressEmpty();
            }}
            style={{ position: 'absolute', inset: 0, overflow: 'auto' }}
        >
            {props.children}
        </div>
    );
});
