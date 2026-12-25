import { t } from '@/text';

export interface ProfileDocumentation {
    setupGuideUrl?: string; // Link to official setup documentation
    description: string; // Clear description of what this profile does
    environmentVariables: {
        name: string; // Environment variable name (e.g., "Z_AI_BASE_URL")
        expectedValue: string; // What value it should have (e.g., "https://api.z.ai/api/anthropic")
        description: string; // What this variable does
        isSecret: boolean; // Whether this is a secret (never retrieve or display actual value)
    }[];
    shellConfigExample: string; // Example .zshrc/.bashrc configuration
}

/**
 * Get documentation for a built-in profile.
 * Returns setup instructions, expected values, and configuration examples.
 */
export const getBuiltInProfileDocumentation = (id: string): ProfileDocumentation | null => {
    switch (id) {
        case 'anthropic':
            return {
                description: t('profiles.documentation.anthropic'),
                environmentVariables: [],
                shellConfigExample: `# No additional environment variables needed.
# Make sure you are logged in to Claude Code on the target machine:
# 1) Run: claude
# 2) Then run: /login
#
# If you want to use an API key instead of CLI login, set:
# export ANTHROPIC_AUTH_TOKEN="sk-..."`,
            };
        case 'codex':
            return {
                setupGuideUrl: 'https://developers.openai.com/codex/get-started',
                description: t('profiles.documentation.codex'),
                environmentVariables: [],
                shellConfigExample: `# No additional environment variables needed.
# Make sure you are logged in to Codex on the target machine:
# 1) Run: codex login`,
            };
        case 'deepseek':
            return {
                setupGuideUrl: 'https://api-docs.deepseek.com/',
                description: t('profiles.documentation.viaAnthropic', { name: 'DeepSeek Reasoner' }),
                environmentVariables: [
                    {
                        name: 'DEEPSEEK_BASE_URL',
                        expectedValue: 'https://api.deepseek.com/anthropic',
                        description: t('profiles.documentation.anthropicEndpoint', { name: 'DeepSeek' }),
                        isSecret: false,
                    },
                    {
                        name: 'DEEPSEEK_AUTH_TOKEN',
                        expectedValue: 'sk-...',
                        description: t('profiles.documentation.apiKey', { name: 'DeepSeek' }),
                        isSecret: true,
                    },
                    {
                        name: 'DEEPSEEK_API_TIMEOUT_MS',
                        expectedValue: '600000',
                        description: t('profiles.documentation.timeout', { count: 10 }),
                        isSecret: false,
                    },
                    {
                        name: 'DEEPSEEK_MODEL',
                        expectedValue: 'deepseek-reasoner',
                        description: t('profiles.documentation.deepseekModel'),
                        isSecret: false,
                    },
                    {
                        name: 'DEEPSEEK_SMALL_FAST_MODEL',
                        expectedValue: 'deepseek-chat',
                        description: t('profiles.documentation.fastModel'),
                        isSecret: false,
                    },
                    {
                        name: 'DEEPSEEK_CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
                        expectedValue: '1',
                        description: t('profiles.documentation.quietTraffic'),
                        isSecret: false,
                    },
                ],
                shellConfigExample: `# Add to ~/.zshrc or ~/.bashrc:
export DEEPSEEK_BASE_URL="https://api.deepseek.com/anthropic"
export DEEPSEEK_AUTH_TOKEN="sk-YOUR_DEEPSEEK_API_KEY"
export DEEPSEEK_API_TIMEOUT_MS="600000"
export DEEPSEEK_MODEL="deepseek-reasoner"
export DEEPSEEK_SMALL_FAST_MODEL="deepseek-chat"
export DEEPSEEK_CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1"

# Model selection guide:
# - deepseek-reasoner: Best for complex debugging, algorithms, precision (slower but more accurate)
# - deepseek-chat: Best for everyday coding, boilerplate, speed (handles 80% of general tasks)`,
            };
        case 'zai':
            return {
                setupGuideUrl: 'https://docs.z.ai/devpack/tool/claude',
                description: t('profiles.documentation.viaAnthropic', { name: 'Z.AI GLM-4.6' }),
                environmentVariables: [
                    {
                        name: 'Z_AI_BASE_URL',
                        expectedValue: 'https://api.z.ai/api/anthropic',
                        description: t('profiles.documentation.anthropicEndpoint', { name: 'Z.AI' }),
                        isSecret: false,
                    },
                    {
                        name: 'Z_AI_AUTH_TOKEN',
                        expectedValue: 'sk-...',
                        description: t('profiles.documentation.apiKey', { name: 'Z.AI' }),
                        isSecret: true,
                    },
                    {
                        name: 'Z_AI_API_TIMEOUT_MS',
                        expectedValue: '3000000',
                        description: t('profiles.documentation.timeout', { count: 50 }),
                        isSecret: false,
                    },
                    {
                        name: 'Z_AI_MODEL',
                        expectedValue: 'GLM-4.6',
                        description: t('profiles.documentation.defaultModel'),
                        isSecret: false,
                    },
                    {
                        name: 'Z_AI_OPUS_MODEL',
                        expectedValue: 'GLM-4.6',
                        description: t('profiles.documentation.tierModel', { tier: 'Opus' }),
                        isSecret: false,
                    },
                    {
                        name: 'Z_AI_SONNET_MODEL',
                        expectedValue: 'GLM-4.6',
                        description: t('profiles.documentation.tierModel', { tier: 'Sonnet' }),
                        isSecret: false,
                    },
                    {
                        name: 'Z_AI_HAIKU_MODEL',
                        expectedValue: 'GLM-4.5-Air',
                        description: t('profiles.documentation.tierModel', { tier: 'Haiku' }),
                        isSecret: false,
                    },
                ],
                shellConfigExample: `# Add to ~/.zshrc or ~/.bashrc:
export Z_AI_BASE_URL="https://api.z.ai/api/anthropic"
export Z_AI_AUTH_TOKEN="sk-YOUR_ZAI_API_KEY"
export Z_AI_API_TIMEOUT_MS="3000000"
export Z_AI_MODEL="GLM-4.6"
export Z_AI_OPUS_MODEL="GLM-4.6"
export Z_AI_SONNET_MODEL="GLM-4.6"
export Z_AI_HAIKU_MODEL="GLM-4.5-Air"`,
            };
        case 'minimax':
            return {
                setupGuideUrl: 'https://platform.minimax.io/docs/api-reference/api-overview',
                description: t('profiles.documentation.minimaxGlobal'),
                environmentVariables: [
                    {
                        name: 'MINIMAX_BASE_URL',
                        expectedValue: 'https://api.minimax.io/anthropic',
                        description: t('profiles.documentation.anthropicEndpoint', { name: 'MiniMax' }),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_AUTH_TOKEN',
                        expectedValue: '',
                        description: t('profiles.documentation.apiKey', { name: 'MiniMax' }),
                        isSecret: true,
                    },
                    {
                        name: 'MINIMAX_API_TIMEOUT_MS',
                        expectedValue: '600000',
                        description: t('profiles.documentation.timeout', { count: 10 }),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_AUTO_COMPACT_WINDOW',
                        expectedValue: '1000000',
                        description: t('profiles.documentation.compactWindow'),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_MODEL',
                        expectedValue: 'MiniMax-M3.1-Flash',
                        description: t('profiles.documentation.defaultLargeModel'),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_OPUS_MODEL',
                        expectedValue: 'MiniMax-M3.1-Flash',
                        description: t('profiles.documentation.tierModel', { tier: 'Opus' }),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_SONNET_MODEL',
                        expectedValue: 'MiniMax-M3.1-Flash',
                        description: t('profiles.documentation.tierModel', { tier: 'Sonnet' }),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_HAIKU_MODEL',
                        expectedValue: 'MiniMax-M3.1-Flash',
                        description: t('profiles.documentation.backgroundModel'),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
                        expectedValue: '1',
                        description: t('profiles.documentation.quietTraffic'),
                        isSecret: false,
                    },
                ],
                shellConfigExample: `# Add to ~/.zshrc or ~/.bashrc:
export MINIMAX_BASE_URL="https://api.minimax.io/anthropic"
export MINIMAX_AUTH_TOKEN="YOUR_MINIMAX_API_KEY"
export MINIMAX_API_TIMEOUT_MS="600000"
export MINIMAX_AUTO_COMPACT_WINDOW="1000000"
export MINIMAX_MODEL="MiniMax-M3.1-Flash"
export MINIMAX_OPUS_MODEL="MiniMax-M3.1-Flash"
export MINIMAX_SONNET_MODEL="MiniMax-M3.1-Flash"
export MINIMAX_HAIKU_MODEL="MiniMax-M3.1-Flash"
export MINIMAX_CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1"

# Model selection guide:
# - MiniMax-M3.1-Flash: Default model for all tiers, with a 1M-token context window.
# - MiniMax-M3: Alternative model; set MINIMAX_MODEL explicitly to select it.
# Explicit saved/custom model IDs remain supported.`,
            };
        case 'minimax-cn':
            return {
                setupGuideUrl: 'https://platform.minimaxi.com/docs/api-reference/api-overview',
                description: t('profiles.documentation.minimaxChina'),
                environmentVariables: [
                    {
                        name: 'MINIMAX_CN_BASE_URL',
                        expectedValue: 'https://api.minimaxi.com/anthropic',
                        description: t('profiles.documentation.anthropicEndpoint', { name: 'MiniMax' }),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_CN_AUTH_TOKEN',
                        expectedValue: '',
                        description: t('profiles.documentation.apiKey', { name: 'MiniMax' }),
                        isSecret: true,
                    },
                    {
                        name: 'MINIMAX_CN_API_TIMEOUT_MS',
                        expectedValue: '600000',
                        description: t('profiles.documentation.timeout', { count: 10 }),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_CN_AUTO_COMPACT_WINDOW',
                        expectedValue: '1000000',
                        description: t('profiles.documentation.compactWindow'),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_CN_MODEL',
                        expectedValue: 'MiniMax-M3.1-Flash',
                        description: t('profiles.documentation.defaultLargeModel'),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_CN_OPUS_MODEL',
                        expectedValue: 'MiniMax-M3.1-Flash',
                        description: t('profiles.documentation.tierModel', { tier: 'Opus' }),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_CN_SONNET_MODEL',
                        expectedValue: 'MiniMax-M3.1-Flash',
                        description: t('profiles.documentation.tierModel', { tier: 'Sonnet' }),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_CN_HAIKU_MODEL',
                        expectedValue: 'MiniMax-M3.1-Flash',
                        description: t('profiles.documentation.backgroundModel'),
                        isSecret: false,
                    },
                    {
                        name: 'MINIMAX_CN_CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
                        expectedValue: '1',
                        description: t('profiles.documentation.quietTraffic'),
                        isSecret: false,
                    },
                ],
                shellConfigExample: `# Add to ~/.zshrc or ~/.bashrc:
export MINIMAX_CN_BASE_URL="https://api.minimaxi.com/anthropic"
export MINIMAX_CN_AUTH_TOKEN="YOUR_MINIMAX_API_KEY"
export MINIMAX_CN_API_TIMEOUT_MS="600000"
export MINIMAX_CN_AUTO_COMPACT_WINDOW="1000000"
export MINIMAX_CN_MODEL="MiniMax-M3.1-Flash"
export MINIMAX_CN_OPUS_MODEL="MiniMax-M3.1-Flash"
export MINIMAX_CN_SONNET_MODEL="MiniMax-M3.1-Flash"
export MINIMAX_CN_HAIKU_MODEL="MiniMax-M3.1-Flash"
export MINIMAX_CN_CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1"`,
            };
        case 'openai':
            return {
                setupGuideUrl: 'https://platform.openai.com/docs/api-reference',
                description: t('profiles.documentation.openai'),
                environmentVariables: [
                    {
                        name: 'OPENAI_BASE_URL',
                        expectedValue: 'https://api.openai.com/v1',
                        description: t('profiles.documentation.endpoint', { name: 'OpenAI' }),
                        isSecret: false,
                    },
                    {
                        name: 'OPENAI_API_KEY',
                        expectedValue: '',
                        description: t('profiles.documentation.apiKey', { name: 'OpenAI' }),
                        isSecret: true,
                    },
                    {
                        name: 'OPENAI_MODEL',
                        expectedValue: 'gpt-5-codex-high',
                        description: t('profiles.documentation.defaultCodeModel'),
                        isSecret: false,
                    },
                    {
                        name: 'OPENAI_SMALL_FAST_MODEL',
                        expectedValue: 'gpt-5-codex-low',
                        description: t('profiles.documentation.fastModel'),
                        isSecret: false,
                    },
                ],
                shellConfigExample: `# Add to ~/.zshrc or ~/.bashrc:
export OPENAI_BASE_URL="https://api.openai.com/v1"
export OPENAI_API_KEY="sk-YOUR_OPENAI_API_KEY"
export OPENAI_MODEL="gpt-5-codex-high"
export OPENAI_SMALL_FAST_MODEL="gpt-5-codex-low"`,
            };
        case 'azure-openai':
            return {
                setupGuideUrl: 'https://learn.microsoft.com/en-us/azure/ai-services/openai/',
                description: t('profiles.documentation.azureOpenai'),
                environmentVariables: [
                    {
                        name: 'AZURE_OPENAI_API_KEY',
                        expectedValue: 'your-azure-key',
                        description: t('profiles.documentation.apiKey', { name: 'Azure OpenAI' }),
                        isSecret: true,
                    },
                    {
                        name: 'AZURE_OPENAI_API_VERSION',
                        expectedValue: '2024-02-15-preview',
                        description: t('profiles.documentation.apiVersion', { name: 'Azure OpenAI' }),
                        isSecret: false,
                    },
                ],
                shellConfigExample: `# Add to ~/.zshrc or ~/.bashrc:
export AZURE_OPENAI_API_KEY="YOUR_AZURE_API_KEY"
export AZURE_OPENAI_API_VERSION="2024-02-15-preview"

# Then configure Codex provider/base URL in ~/.codex/config.toml or ~/.codex/config.json.`,
            };
        default:
            return null;
    }
};
