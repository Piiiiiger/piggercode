import { describe, expect, it } from 'vitest';

import {
    CAPABILITIES_REQUEST_MACHINE_DETAILS,
    CAPABILITIES_REQUEST_NEW_SESSION,
    buildMachineUpdateFactsRequest,
} from './requests';

describe('what the app asks a machine', () => {
    it('asks for its programs, never for the logins of their own CLIs: accounts are signed in in PiggerCode', () => {
        const requests = [CAPABILITIES_REQUEST_NEW_SESSION, CAPABILITIES_REQUEST_MACHINE_DETAILS, buildMachineUpdateFactsRequest()];

        expect(JSON.stringify(requests)).not.toContain('includeLoginStatus');
    });
});
