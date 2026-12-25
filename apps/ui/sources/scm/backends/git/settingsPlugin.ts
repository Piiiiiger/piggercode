import type { ScmBackendSettingsPlugin } from '@/scm/settings/scmBackendSettingsPlugin';
import { t } from '@/text';

export const gitScmBackendSettingsPlugin: ScmBackendSettingsPlugin = {
    backendId: 'git',
    title: 'Git',
    get description() { return t('sourceControl.backends.git.description'); },
    infoItems: [
        {
            id: 'commitModel',
            get title() { return t('sourceControl.backends.commitModel'); },
            get subtitle() { return t('sourceControl.backends.git.commitModel'); },
            iconName: 'stack-simple',
        },
        {
            id: 'partialSelection',
            get title() { return t('sourceControl.backends.partialSelection'); },
            get subtitle() { return t('sourceControl.backends.git.partialSelection'); },
            iconName: 'scissors',
        },
    ],
};
