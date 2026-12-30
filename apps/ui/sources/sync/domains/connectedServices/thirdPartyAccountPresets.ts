/**
 * What each provider documents for Claude Code. It only fills in the form of a new account: every value stays
 * editable, and an account keeps its own values when an entry here changes.
 */
export const THIRD_PARTY_ACCOUNT_PRESETS = [
    // https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/
    { id: 'deepseek', baseUrl: 'https://api.deepseek.com/anthropic', model: 'deepseek-flash[1m]', smallModel: 'deepseek-flash', contextWindowTokens: 786_432 },
    // https://docs.bigmodel.cn/cn/coding-plan/tool/claude
    { id: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/anthropic', model: 'glm-5.4[1m]', smallModel: 'glm-5.3-flash[1m]', contextWindowTokens: 512_000 },
    // https://docs.z.ai/devpack/tool/claude
    { id: 'zai', baseUrl: 'https://api.z.ai/api/anthropic', model: 'glm-5.4[1m]', smallModel: 'glm-5.3-flash[1m]', contextWindowTokens: 1_000_000 },
    // https://platform.minimax.cn/docs/token-plan/claude-code
    { id: 'minimaxChina', baseUrl: 'https://api.minimax.cn/anthropic', model: 'MiniMax-M4[1m]', contextWindowTokens: 524_288 },
    // https://platform.minimax.io/docs/token-plan/claude-code
    { id: 'minimaxInternational', baseUrl: 'https://api.minimax.io/anthropic', model: 'MiniMax-M4[1m]', contextWindowTokens: 524_288 },
    // https://platform.kimi.com/docs/guide/claude-code-kimi.md
    { id: 'kimiChina', baseUrl: 'https://api.moonshot.cn/anthropic', model: 'kimi-k3[1m]', contextWindowTokens: 1_000_000 },
    { id: 'kimiInternational', baseUrl: 'https://api.moonshot.ai/anthropic', model: 'kimi-k3[1m]', contextWindowTokens: 1_000_000 },
    // https://help.aliyun.com/zh/model-studio/claude-code (pay as you go)
    { id: 'bailian', baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic', model: 'qwen3.7-max', smallModel: 'qwen3.6-flash' },
] as const satisfies readonly Readonly<{
    id: string;
    baseUrl: string;
    model: string;
    smallModel?: string;
    contextWindowTokens?: number;
}>[];

export type ThirdPartyAccountPresetId = (typeof THIRD_PARTY_ACCOUNT_PRESETS)[number]['id'];
