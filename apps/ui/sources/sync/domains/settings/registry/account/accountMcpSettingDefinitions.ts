import { McpServersSettingsV1Schema, defineSettingDefinitions } from '@piggercode/protocol';

export const ACCOUNT_MCP_SETTING_DEFINITIONS = defineSettingDefinitions({
    mcpServersSettingsV1: {
        schema: McpServersSettingsV1Schema.default({ v: 1, strictMode: false, servers: [], bindings: [] }),
        default: { v: 1, strictMode: false, servers: [], bindings: [] },
        description: 'Stored MCP server catalog and bindings',
        storageScope: 'account',
    },
});
