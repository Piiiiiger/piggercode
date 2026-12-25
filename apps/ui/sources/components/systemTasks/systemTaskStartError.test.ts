import { describe, expect, it } from 'vitest';

import { t } from '@/text';

import {
    describeSystemTaskFailure,
    describeSystemTaskStartFailure,
    isSystemTaskBridgeUnavailableError,
} from './systemTaskStartError';

describe('systemTaskStartError', () => {
    it('treats the canonical unavailable token as bridge-unavailable', () => {
        expect(isSystemTaskBridgeUnavailableError(new Error('system_tasks_unavailable'))).toBe(true);
    });

    it('does not classify unrelated bridge wording as bridge-unavailable', () => {
        expect(isSystemTaskBridgeUnavailableError(new Error('failed to start hsetup bridge probe'))).toBe(false);
    });

    it('says what failed, then why', () => {
        expect(describeSystemTaskStartFailure(new Error('system_tasks_unavailable'))).toBe(t('settings.systemTaskBridgeUnavailable'));
        expect(describeSystemTaskStartFailure(new Error('  hsetup: no such file  ')))
            .toBe(`${t('settings.systemTaskStartFailed')}\n\nhsetup: no such file`);
        expect(describeSystemTaskStartFailure('hsetup: no such file')).toBe(describeSystemTaskStartFailure(new Error('hsetup: no such file')));
        expect(describeSystemTaskStartFailure(null)).toBe(t('settings.systemTaskStartFailed'));
        expect(describeSystemTaskFailure({ code: 'install_failed', message: 'The disk is full.' }))
            .toBe(`${t('settings.systemTaskFailed')}\n\nThe disk is full.`);
    });
});
