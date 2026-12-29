import { describe, expect, it } from 'vitest';

import {
    resolveSessionRowAttentionState,
    resolveSessionRowPresentation,
} from './resolveSessionRowPresentation';

describe('resolveSessionRowPresentation', () => {
    it('maps canonical list thinking attention to product working presentation', () => {
        expect(resolveSessionRowAttentionState('thinking')).toBe('working');
    });

    it('keeps minimal working rows to a left indicator without a status line', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'working',
            density: 'minimal',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'working',
            titleTone: 'emphasized',
            secondaryLine: 'none',
        });
    });

    it('keeps active work visible when the row prefers a path subtitle', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'working',
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'working',
            titleTone: 'emphasized',
            secondaryLine: 'status',
        });
    });

    it('gives retained working rows a dedicated status text instead of live status', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'working',
            workingRetained: true,
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'working',
            titleTone: 'emphasized',
            secondaryLine: 'status',
            statusTextKey: 'status.workingRetained',
        });
    });

    it('does not apply the retained status text to live working rows', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'working',
            workingRetained: false,
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        }).statusTextKey).toBeUndefined();
    });

    it('explains a standing row that has nothing else to say', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'quiet',
            standing: true,
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'standing',
            titleTone: 'quiet',
            secondaryLine: 'status',
            statusTextKey: 'status.keptInAttention',
        });
    });

    it('lets every real attention signal outrank standing', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'unread',
            standing: true,
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'unread',
            titleTone: 'emphasized',
            secondaryLine: 'path',
        });
        expect(resolveSessionRowPresentation({
            attentionState: 'working',
            standing: true,
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'working',
            titleTone: 'emphasized',
            secondaryLine: 'status',
        });
    });

    it('leaves a quiet row untouched when it is not standing', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'quiet',
            standing: false,
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'none',
            titleTone: 'quiet',
            secondaryLine: 'path',
        });
    });

    it('still names the standing state on a minimal row that draws no status line', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'quiet',
            standing: true,
            density: 'minimal',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'standing',
            titleTone: 'quiet',
            secondaryLine: 'none',
            statusTextKey: 'status.keptInAttention',
        });
    });

    it('keeps blocked active work visible when the row prefers a path subtitle', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'permission_required',
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'permission',
            titleTone: 'emphasized',
            secondaryLine: 'status',
        });
        expect(resolveSessionRowPresentation({
            attentionState: 'action_required',
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'action',
            titleTone: 'emphasized',
            secondaryLine: 'status',
        });
    });

    it('does not request status UI for quiet online rows', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'quiet',
            density: 'default',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'none',
            titleTone: 'quiet',
            secondaryLine: 'none',
        });
    });

    it('requests a ready subtitle for non-minimal ready rows', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'ready',
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'ready',
            titleTone: 'emphasized',
            secondaryLine: 'status',
            statusTextKey: 'status.readyForReview',
        });
    });

    it('requests an error subtitle for non-minimal failed rows', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'failed',
            density: 'default',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'failed',
            titleTone: 'emphasized',
            secondaryLine: 'status',
            statusTextKey: 'status.error',
        });
    });

    it('keeps attention indicators over background activity while retaining the background status line', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'unread',
            backgroundActive: true,
            density: 'default',
            requestedSecondaryLineMode: 'path',
            hasPathSubtitle: true,
        })).toEqual({
            attentionIndicator: 'unread',
            titleTone: 'emphasized',
            secondaryLine: 'status',
            backgroundActivityStatusLine: true,
        });
        expect(resolveSessionRowPresentation({
            attentionState: 'pending',
            backgroundActive: true,
            density: 'default',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        })).toEqual({
            attentionIndicator: 'pending',
            titleTone: 'emphasized',
            secondaryLine: 'status',
            backgroundActivityStatusLine: true,
        });
        // A finished turn awaiting review says so: that reply is what needs the person, not the
        // background work still running beside it.
        expect(resolveSessionRowPresentation({
            attentionState: 'ready',
            backgroundActive: true,
            density: 'default',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        })).toEqual({
            attentionIndicator: 'ready',
            titleTone: 'emphasized',
            secondaryLine: 'status',
            statusTextKey: 'status.readyForReview',
        });
        expect(resolveSessionRowPresentation({
            attentionState: 'permission_required',
            backgroundActive: true,
            density: 'default',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        })).toEqual({
            attentionIndicator: 'permission',
            titleTone: 'emphasized',
            secondaryLine: 'status',
        });
        expect(resolveSessionRowPresentation({
            attentionState: 'action_required',
            backgroundActive: true,
            density: 'default',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        }).attentionIndicator).toBe('action');
        expect(resolveSessionRowPresentation({
            attentionState: 'failed',
            backgroundActive: true,
            density: 'default',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        }).attentionIndicator).toBe('failed');
    });

    it('uses the normal working indicator without a secondary line in minimal background-active rows', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'quiet',
            backgroundActive: true,
            density: 'minimal',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        })).toEqual({
            attentionIndicator: 'working',
            titleTone: 'quiet',
            secondaryLine: 'none',
        });
    });

    it('keeps a quiet background-active row title quiet while showing the working indicator', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'quiet',
            backgroundActive: true,
            density: 'default',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        })).toEqual({
            attentionIndicator: 'working',
            titleTone: 'quiet',
            secondaryLine: 'status',
            backgroundActivityStatusLine: true,
        });
    });

    it('names a finished or failed turn on a minimal row that draws no status line', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'ready',
            density: 'minimal',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        })).toEqual({
            attentionIndicator: 'ready',
            titleTone: 'emphasized',
            secondaryLine: 'none',
            statusTextKey: 'status.readyForReview',
        });
        expect(resolveSessionRowPresentation({
            attentionState: 'failed',
            density: 'minimal',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        })).toEqual({
            attentionIndicator: 'failed',
            titleTone: 'emphasized',
            secondaryLine: 'none',
            statusTextKey: 'status.error',
        });
    });

    it('uses distinct indicator variants for blocked attention states', () => {
        expect(resolveSessionRowPresentation({
            attentionState: 'permission_required',
            density: 'minimal',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        }).attentionIndicator).toBe('permission');
        expect(resolveSessionRowPresentation({
            attentionState: 'action_required',
            density: 'minimal',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        }).attentionIndicator).toBe('action');
        expect(resolveSessionRowPresentation({
            attentionState: 'failed',
            density: 'minimal',
            requestedSecondaryLineMode: 'status',
            hasPathSubtitle: false,
        }).attentionIndicator).toBe('failed');
    });
});
