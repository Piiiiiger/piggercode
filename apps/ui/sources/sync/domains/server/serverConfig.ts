import { getActiveServerUrl } from './serverProfiles';
import { getResetToDefaultServerId } from './serverProfiles';
import { setActiveServer, upsertAndActivateServer } from './serverRuntime';
import { canonicalizeServerUrl } from './url/serverUrlCanonical';
import { readConfiguredServerUrlEnv } from './readConfiguredServerUrlEnv';
import { t } from '@/text';

function normalizeUrl(raw: string): string {
    return canonicalizeServerUrl(raw);
}

function getDefaultServerUrl(): string {
    return normalizeUrl(readConfiguredServerUrlEnv());
}

export function getServerUrl(): string {
    return getActiveServerUrl();
}

export function setServerUrl(url: string | null): void {
    const normalized = normalizeUrl(String(url ?? ''));
    if (!normalized) {
        setActiveServer({ serverId: getResetToDefaultServerId(), scope: 'device' });
        return;
    }

    upsertAndActivateServer({ serverUrl: normalized, scope: 'device' });
}

export function isUsingCustomServer(): boolean {
    return getServerUrl() !== getDefaultServerUrl();
}

export function validateServerUrl(url: string): { valid: boolean; error?: string } {
    if (!url || !url.trim()) {
        return { valid: false, error: t('server.enterServerUrl') };
    }

    const normalized = normalizeUrl(url);
    if (!normalized) {
        return { valid: false, error: t('server.invalidServerUrl') };
    }
    return { valid: true };
}
