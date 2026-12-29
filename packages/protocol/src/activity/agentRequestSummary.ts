function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function firstString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function extractFirstPath(locations: unknown): string | null {
    if (!Array.isArray(locations) || locations.length === 0) return null;
    const first = asRecord(locations[0]);
    if (!first) return null;
    return (
        firstString(first.path) ??
        firstString(first.filePath) ??
        null
    );
}

export function extractFilePathLike(input: unknown): string | null {
    const obj = asRecord(input);
    if (!obj) return null;

    // Common ACP-style format: { locations: [{ path }] }
    const locPath = extractFirstPath(obj.locations);
    if (locPath) return locPath;

    // ACP-style nested format: { toolCall: { content: [{ path }] } }
    const toolCall = asRecord(obj.toolCall);
    const toolCallLocPath = extractFirstPath(toolCall?.locations);
    if (toolCallLocPath) return toolCallLocPath;
    const contentArr = toolCall && Array.isArray(toolCall.content) ? toolCall.content : null;
    if (contentArr && contentArr.length > 0) {
        const first = asRecord(contentArr[0]);
        const nestedPath = firstString(first?.path);
        if (nestedPath) return nestedPath;
    }

    // ACP-style array format: { input: [{ path }] }
    const inputArr = Array.isArray(obj.input) ? obj.input : null;
    if (inputArr && inputArr.length > 0) {
        const first = asRecord(inputArr[0]);
        const nestedPath = firstString(first?.path);
        if (nestedPath) return nestedPath;
    }

    // ACP diff-style format: { items: [{ path }] }
    const itemPath = extractFirstPath(obj.items);
    if (itemPath) return itemPath;

    return (
        firstString(obj.filePath) ??
        firstString(obj.file_path) ??
        firstString(obj.path) ??
        firstString(obj.filepath) ??
        firstString(obj.file) ??
        firstString(obj.filename) ??
        firstString(obj.fileName) ??
        null
    );
}
