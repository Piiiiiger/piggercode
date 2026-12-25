import type { ImportedMcpInputDefinitionV1, ImportedMcpServerDraftV1 } from './parseImportedMcpServerJson';
import { t } from '@/text';

export type McpQuickInstallPresetId =
    | 'playwright'
    | 'context7'
    | 'sequential-thinking'
    | 'github';

export type McpQuickInstallPreset = Readonly<{
    id: McpQuickInstallPresetId;
    title: string;
    description: string;
    iconName: string;
}>;

type QuickInstallDraft = Readonly<{
    preset: McpQuickInstallPreset;
    server: ImportedMcpServerDraftV1;
    inputs: ImportedMcpInputDefinitionV1[];
}>;

const PRESETS: readonly QuickInstallDraft[] = [
    {
        preset: {
            id: 'playwright',
            title: 'Playwright',
            get description() { return t('settings.mcpServersPresets.playwright'); },
            iconName: 'globe',
        },
        server: {
            name: 'playwright',
            transport: 'stdio',
            stdio: {
                command: 'npx',
                args: ['-y', '@playwright/mcp@latest'],
            },
            env: {},
            enabled: true,
            warnings: [],
        },
        inputs: [],
    },
    {
        preset: {
            id: 'context7',
            title: 'Context7',
            get description() { return t('settings.mcpServersPresets.context7'); },
            iconName: 'book',
        },
        server: {
            name: 'context7',
            transport: 'stdio',
            stdio: {
                command: 'npx',
                args: ['-y', '@upstash/context7-mcp@latest'],
            },
            env: {},
            enabled: true,
            warnings: [],
        },
        inputs: [],
    },
    {
        preset: {
            id: 'sequential-thinking',
            title: 'Sequential Thinking',
            get description() { return t('settings.mcpServersPresets.sequentialThinking'); },
            iconName: 'git-branch',
        },
        server: {
            name: 'sequential_thinking',
            title: 'Sequential Thinking',
            transport: 'stdio',
            stdio: {
                command: 'npx',
                args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
            },
            env: {},
            enabled: true,
            warnings: [],
        },
        inputs: [],
    },
    {
        preset: {
            id: 'github',
            title: 'GitHub',
            get description() { return t('settings.mcpServersPresets.github'); },
            iconName: 'github-logo',
        },
        server: {
            name: 'github',
            transport: 'stdio',
            stdio: {
                command: 'npx',
                args: ['-y', '@modelcontextprotocol/server-github'],
            },
            env: {
                GITHUB_TOKEN: { t: 'input', inputId: 'github_token' },
            },
            enabled: true,
            warnings: [],
        },
        inputs: [{
            inputId: 'github_token',
            get title() { return t('settings.mcpServersPresets.githubTokenTitle'); },
            get description() { return t('settings.mcpServersPresets.githubToken'); },
            secret: true,
            suggestedEnvVarName: 'GITHUB_TOKEN',
        }],
    },
] as const;

export function listMcpQuickInstallPresets(): readonly McpQuickInstallPreset[] {
    return PRESETS.map((preset) => preset.preset);
}

export function buildQuickInstallMcpDraft(id: McpQuickInstallPresetId): QuickInstallDraft {
    const preset = PRESETS.find((entry) => entry.preset.id === id);
    if (!preset) {
        throw new Error(`Unknown MCP quick install preset: ${id}`);
    }
    return preset;
}
