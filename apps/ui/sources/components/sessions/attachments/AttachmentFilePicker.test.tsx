import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createModalModuleMock, renderScreen } from '@/dev/testkit';
import { t } from '@/text';

const nativePickFilesSpy = vi.hoisted(() => vi.fn<(params?: unknown) => Promise<unknown[]>>(async () => []));

vi.mock('@/utils/files/nativePickFiles', () => ({
    nativePickFiles: (params?: unknown) => nativePickFilesSpy(params),
}));

const modalMock = createModalModuleMock();
vi.mock('@/modal', () => modalMock.module);

describe('AttachmentFilePicker', () => {
    beforeEach(() => {
        nativePickFilesSpy.mockReset();
        modalMock.spies.alert.mockReset();
        nativePickFilesSpy.mockResolvedValue([]);
    });

    it('hands over the files that were picked', async () => {
        const { AttachmentFilePicker } = await import('./AttachmentFilePicker');
        const onAttachmentsPicked = vi.fn();
        const ref = React.createRef<any>();

        nativePickFilesSpy.mockResolvedValueOnce([
            {
                kind: 'native',
                uri: 'file:///tmp/note.txt',
                name: 'note.txt',
                sizeBytes: 12,
                mimeType: 'text/plain',
            },
        ]);

        await renderScreen(
            <AttachmentFilePicker
                ref={ref}
                onAttachmentsPicked={onAttachmentsPicked}
                multiple={false}
            />,
        );
        await ref.current?.openFiles?.();

        expect(nativePickFilesSpy).toHaveBeenCalled();
        expect(onAttachmentsPicked).toHaveBeenCalledWith([
            expect.objectContaining({
                kind: 'native',
                uri: 'file:///tmp/note.txt',
                name: 'note.txt',
                mimeType: 'text/plain',
            }),
        ]);
    });

    it('tells why the files could not be picked and publishes nothing', async () => {
        const { AttachmentFilePicker } = await import('./AttachmentFilePicker');
        const onAttachmentsPicked = vi.fn();
        const ref = React.createRef<any>();
        const pickerError = new Error('native file picker failed');

        nativePickFilesSpy.mockRejectedValueOnce(pickerError);

        await renderScreen(
            <AttachmentFilePicker
                ref={ref}
                onAttachmentsPicked={onAttachmentsPicked}
                multiple={false}
            />,
        );
        await ref.current?.openFiles?.();
        await Promise.resolve();

        expect(onAttachmentsPicked).not.toHaveBeenCalled();
        expect(modalMock.spies.alert).toHaveBeenCalledWith(t('common.error'), 'native file picker failed');
    });
});
