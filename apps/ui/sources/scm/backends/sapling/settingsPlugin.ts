import type { ScmBackendSettingsPlugin } from '@/scm/settings/scmBackendSettingsPlugin';
import { t } from '@/text';

export const saplingScmBackendSettingsPlugin: ScmBackendSettingsPlugin = {
    backendId: 'sapling',
    title: 'Sapling',
    get description() { return t('sourceControl.backends.sapling.description'); },
    infoItems: [
        {
            id: 'commitModel',
            get title() { return t('sourceControl.backends.commitModel'); },
            get subtitle() { return t('sourceControl.backends.sapling.commitModel'); },
            iconName: 'git-branch',
        },
        {
            id: 'partialSelection',
            get title() { return t('sourceControl.backends.partialSelection'); },
            get subtitle() { return t('sourceControl.backends.sapling.partialSelection'); },
            iconName: 'eye-slash',
        },
    ],
};
