import {
    ActionsSettingsV1Schema,
} from '@piggercode/protocol';

export function applyAccountSettingsPerEntryParsing(params: {
    key: string;
    value: unknown;
    result: Record<string, unknown>;
}): boolean {
    const { key, value, result } = params;

    if (key === 'actionsSettingsV1') {
        const parsedActionsSettings = ActionsSettingsV1Schema.safeParse(value);
        if (parsedActionsSettings.success) {
            result.actionsSettingsV1 = parsedActionsSettings.data;
        }
        return true;
    }

    return false;
}
