import * as React from 'react';

import { Modal } from '@/modal';
import { t } from '@/text';
import { failureReasonText } from '@/utils/errors/describeFailure';
import type { AttachmentFilePickerHandle, AttachmentFilePickerProps, PickedAttachment } from './AttachmentFilePicker.types';
import { nativePickFiles } from '@/utils/files/nativePickFiles';

function tellPickerFailure(error: unknown): void {
    Modal.alert(t('common.error'), failureReasonText(error));
}

export const AttachmentFilePicker = React.forwardRef<AttachmentFilePickerHandle, AttachmentFilePickerProps>(
    function AttachmentFilePicker(props, ref) {
        const onPickedRef = React.useRef(props.onAttachmentsPicked);
        onPickedRef.current = props.onAttachmentsPicked;

        const openFiles = React.useCallback(() => {
            void (async () => {
                try {
                    const picked = await nativePickFiles({ multiple: props.multiple });
                    if (picked.length > 0) onPickedRef.current(picked as PickedAttachment[]);
                } catch (error) {
                    tellPickerFailure(error);
                }
            })();
        }, [props.multiple]);

        React.useImperativeHandle(ref, () => ({ openFiles }), [openFiles]);

        return null;
    }
);
