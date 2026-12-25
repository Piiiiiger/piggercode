import { beforeAll, describe, expect, it } from 'vitest';

import { getAgentCore } from '@/agents/registry/registryCore';
import {
    installMcpServersCommonModuleMocks,
} from './mcpServersTestHelpers';

const installMcpServerUiMocks = () => installMcpServersCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => `tx:${key}` });
    },
});

installMcpServerUiMocks();

let resolveDetectedProviderName: typeof import('./mcpServerUi').resolveDetectedProviderName;
let formatDetectedWarning: typeof import('./mcpServerUi').formatDetectedWarning;

describe('resolveDetectedProviderName', () => {
    beforeAll(async () => {
        ({ resolveDetectedProviderName } = await import('./mcpServerUi'));
    });

    it('resolves detected provider labels through the agent registry, including flavor aliases', () => {
        expect(resolveDetectedProviderName('claude')).toBe(`tx:${getAgentCore('claude').displayNameKey}`);
        expect(resolveDetectedProviderName('openai')).toBe(`tx:${getAgentCore('codex').displayNameKey}`);
    });

    it('falls back to the raw provider when no registered agent matches', () => {
        expect(resolveDetectedProviderName('unknown-provider')).toBe('unknown-provider');
    });
});

describe('formatDetectedWarning', () => {
    beforeAll(async () => {
        ({ formatDetectedWarning } = await import('./mcpServerUi'));
    });

    it('says what is wrong with a configuration file, which one, and the reason or the words that came with it', () => {
        expect(formatDetectedWarning({ provider: 'claude', code: 'parse_failed', path: '/h/.claude.json' }))
            .toBe('tx:settings.mcpServersDetectWarnings.parse_failed\n/h/.claude.json');
        const unread = { provider: 'claude', code: 'read_failed', path: '/h/.claude.json', detail: 'EACCES: permission denied' } as const;
        expect(formatDetectedWarning(unread))
            .toBe('tx:settings.mcpServersDetectWarnings.read_failed\n/h/.claude.json\nEACCES: permission denied');
        expect(formatDetectedWarning({ ...unread, failureReason: { code: 'access_denied' } }))
            .toBe('tx:settings.mcpServersDetectWarnings.read_failed\n/h/.claude.json\ntx:failureReasons.access_denied');
    });
});
