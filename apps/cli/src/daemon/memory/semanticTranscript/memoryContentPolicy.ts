export type MemoryContentPolicy = Readonly<{
    includeUserMessages?: boolean;
    includeAssistantMessages?: boolean;
    includeReasoning?: boolean;
    includeToolSummaries?: boolean;
}>;

export function normalizeMemoryContentPolicy(policy?: MemoryContentPolicy | null): Required<MemoryContentPolicy> {
    return {
        includeUserMessages: policy?.includeUserMessages !== false,
        includeAssistantMessages: policy?.includeAssistantMessages !== false,
        includeReasoning: policy?.includeReasoning === true,
        includeToolSummaries: policy?.includeToolSummaries === true,
    };
}
