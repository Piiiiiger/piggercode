import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstance, renderScreen, standardCleanup } from '@/dev/testkit';

const modalMock = vi.hoisted(() => {
    const show = vi.fn<(config: unknown) => string>((config) => {
        void config;
        return 'modal-id';
    });
    const hide = vi.fn();
    return {
        spies: { show, hide },
        module: {
            Modal: {
                show,
                hide,
                update: vi.fn(),
                alert: vi.fn(),
                alertAsync: vi.fn(),
                prompt: vi.fn(),
                confirm: vi.fn(),
            },
            useOptionalModal: () => ({
                state: { modals: [] },
                showModal: show,
                hideModal: hide,
                updateCustomModalProps: vi.fn(),
            }),
            ModalProvider: ({ children }: { children?: React.ReactNode }) => children ?? null,
        },
    };
});

vi.mock('@/modal', () => modalMock.module);

vi.mock('@/components/ui/motion', () => ({
    SlideTransitionSwitch: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));

function resetMocks() {
    modalMock.spies.show.mockClear();
    modalMock.spies.hide.mockClear();
}

/**
 * R13 — Premium UI gaps round 2 (Fix 6): the motion-primitives dev section
 * MUST be registered on the dev page and MUST open a Modal.show() preview when
 * the row is pressed, exactly once per press.
 */
describe('MotionPreviewDevSection', () => {
    beforeEach(() => {
        resetMocks();
    });

    afterEach(() => {
        standardCleanup();
    });

    it('renders the slide-variants entry row with a stable testID', async () => {
        const { MotionPreviewDevSection } = await import('./MotionPreviewDevSection');
        const screen = await renderScreen(<MotionPreviewDevSection />);
        expect(screen.findByTestId('dev-motion-preview-slide-variants')).toBeTruthy();
    });

    it('opens the variants preview modal when the entry row is pressed', async () => {
        const { MotionPreviewDevSection } = await import('./MotionPreviewDevSection');
        const screen = await renderScreen(<MotionPreviewDevSection />);

        pressTestInstance(
            screen.findByTestId('dev-motion-preview-slide-variants'),
            'slide variants preview',
        );

        expect(modalMock.spies.show).toHaveBeenCalledTimes(1);
        const config = modalMock.spies.show.mock.calls[0]?.[0] as Readonly<{
            component?: unknown;
            props?: Record<string, unknown>;
        }> | undefined;
        expect(config).toBeTruthy();
        // The preview modal renders a component that accepts an `onClose` prop
        // wired to Modal.hide(); contract is satisfied by the presence of the
        // close handler in props.
        expect(typeof (config?.props as { onClose?: unknown } | undefined)?.onClose).toBe('function');
    });
});
