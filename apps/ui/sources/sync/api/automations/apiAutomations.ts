import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { serverFetch } from '@/sync/http/client';

import {
    ApiAutomationSchema,
    type ApiAutomation,
} from './apiAutomationTypes';
import { getAutomationAuthHeaders, readAutomationJsonOrThrow } from './apiAutomationHttp';

export async function listAutomations(credentials: AuthCredentials): Promise<ApiAutomation[]> {
    const response = await serverFetch('/v2/automations', {
        headers: getAutomationAuthHeaders(credentials),
    }, { includeAuth: false });
    const raw = await readAutomationJsonOrThrow(response);
    return ApiAutomationSchema.array().parse(raw);
}
