import { afterEach, describe, expect, it } from 'vitest';

import {
    clearMountedSessionRealtimeTranscriptConsumers,
    readMountedSessionRealtimeTranscriptConsumerSessionIds,
    readMountedSessionTranscriptConsumerSessionIdsForRetention,
    registerSessionTranscriptRetentionConsumer,
} from './sessionRealtimeTranscriptConsumers';

describe('sessionRealtimeTranscriptConsumers retention holds', () => {
    afterEach(() => {
        clearMountedSessionRealtimeTranscriptConsumers();
    });

    it('excludes retention-only holds from realtime routing reads but includes them for retention', () => {
        const unregister = registerSessionTranscriptRetentionConsumer('s-retained');

        expect(readMountedSessionRealtimeTranscriptConsumerSessionIds()).toEqual([]);
        expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual(['s-retained']);

        unregister();
        expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual([]);
    });

    it('keeps the retention hold while any consumer for the session remains mounted', () => {
        const first = registerSessionTranscriptRetentionConsumer('s-shared');
        const second = registerSessionTranscriptRetentionConsumer('s-shared');

        first();
        expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual(['s-shared']);

        second();
        expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual([]);
    });

    it('ignores blank session ids for retention holds', () => {
        const unregister = registerSessionTranscriptRetentionConsumer('   ');
        expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual([]);
        unregister();
    });
});
